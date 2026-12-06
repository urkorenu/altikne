import type { Db } from "./db.ts";
import {
  addManualPantryItem,
  adjustHouseholdInventory,
  inferLocationFromName,
  lookupProductForHousehold,
  type InventoryJoinedRow,
} from "./pantry.ts";
import { HttpError, clampString, logEvent } from "./security.ts";

const VALID_LOCATIONS = new Set(["מזווה", "מקרר", "מקפיא", "אחר"]);
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash";

export type ParsedReceiptItem = {
  name: string;
  barcode: string | null;
  quantity: number;
  unit: string | null;
  location: string;
  matchedCatalog: boolean;
};

export type ParsedReceiptResult = {
  storeName: string | null;
  items: ParsedReceiptItem[];
};

export function isReceiptScannerConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

const RECEIPT_PROMPT = `You are parsing a photo or screenshot of an Israeli supermarket receipt (usually in Hebrew, e.g. Shufersal, Rami Levy, Yohananof, Victory, Osher Ad, Carrefour, Tiv Taam, AM:PM).

Extract ONLY actual grocery, food, beverage, or household pantry items purchased.
STRICTLY EXCLUDE:
- Plastic bag fees (שקית / שקיות / נשיאה)
- Bottle deposits (פיקדון)
- Discounts, coupons, club promotions, negative refund lines (הנחה, מבצע, קופון, מועדון)
- Subtotals, totals, VAT, payment/credit card lines, change, store header/address (סה"כ, מע"מ, אשראי, מזומן, עודף)

Rules for each item:
1. Clean up truncated Hebrew thermal-printer abbreviations into natural readable Hebrew product names (e.g. "חלב תנו 3% 1ל" -> "חלב תנובה 3% 1 ליטר", "עגב שרי" -> "עגבניות שרי", "מלפפונים מש" -> "מלפפונים").
2. Set "quantity" to the integer count of packages/units purchased (e.g. if the receipt shows "2 x ..." set quantity to 2; for weighted produce like "0.85 ק"ג עגבניות" set quantity to 1 and unit to "0.85 ק״ג").
3. If an EAN/Israeli barcode (8 to 14 digits, often starting with 729) appears on the item line, include it in "barcode"; otherwise null.
4. Choose the best Hebrew storage "location" from: "מקרר" (fridge: dairy, meat, eggs, fresh produce, dips), "מקפיא" (freezer: frozen foods, ice cream), "מזווה" (pantry: dry goods, canned, pasta, snacks, drinks, bread, oil, spices), or "אחר" (cleaning/non-food household).
5. Also extract "storeName" if visible on the receipt header (e.g. "שופרסל", "רמי לוי"), otherwise null.`;

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    storeName: { type: "STRING", nullable: true },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          barcode: { type: "STRING", nullable: true },
          quantity: { type: "NUMBER" },
          unit: { type: "STRING", nullable: true },
          location: {
            type: "STRING",
            enum: ["מזווה", "מקרר", "מקפיא", "אחר"],
          },
        },
        required: ["name", "quantity", "location"],
      },
    },
  },
  required: ["items"],
};

const NON_FOOD_EXCLUSION_RE =
  /^(שקית|שקיות|שקית נשיאה|פיקדון|הנח[הת]|מבצע|סה"?כ|מע"?מ|לתשלום|אשראי|מזומן|עודף|קופון)/;

export async function normalizeParsedReceipt(
  householdId: string,
  raw: {
    storeName?: unknown;
    items?: unknown;
  },
): Promise<ParsedReceiptResult> {
  const storeName = clampString(raw.storeName, 80);
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const dedup = new Map<string, ParsedReceiptItem>();

  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const rawName = clampString(obj.name, 140);
    if (!rawName || NON_FOOD_EXCLUSION_RE.test(rawName)) {
      continue;
    }

    const rawBarcode = clampString(obj.barcode, 32)?.replace(/\D/g, "") ?? "";
    const validBarcode =
      rawBarcode.length >= 8 && rawBarcode.length <= 14 ? rawBarcode : null;

    let finalName = rawName;
    let matchedCatalog = false;
    let catalogBarcode: string | null = null;

    if (validBarcode) {
      const catalogProd = await lookupProductForHousehold(householdId, validBarcode);
      if (catalogProd) {
        finalName = catalogProd.name;
        matchedCatalog = true;
        catalogBarcode = catalogProd.barcode;
      }
    }

    const qtyNum = Number(obj.quantity);
    const quantity =
      Number.isFinite(qtyNum) && qtyNum > 0
        ? Math.min(99, Math.max(1, Math.round(qtyNum)))
        : 1;

    const unit = clampString(obj.unit, 32);
    const rawLoc = clampString(obj.location, 20);
    const location =
      rawLoc && VALID_LOCATIONS.has(rawLoc)
        ? rawLoc
        : inferLocationFromName(finalName);

    const dedupKey = catalogBarcode ?? finalName.toLowerCase();
    const existing = dedup.get(dedupKey);
    if (existing) {
      existing.quantity = Math.min(99, existing.quantity + quantity);
    } else {
      dedup.set(dedupKey, {
        name: finalName,
        barcode: catalogBarcode,
        quantity,
        unit,
        location,
        matchedCatalog,
      });
    }

    if (dedup.size >= 80) {
      break;
    }
  }

  return {
    storeName,
    items: Array.from(dedup.values()),
  };
}

export async function parseReceiptImage(
  householdId: string,
  params: { imageBase64: string; mimeType: string },
): Promise<ParsedReceiptResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new HttpError(
      503,
      "receipt_ai_not_configured",
      "GEMINI_API_KEY is not configured",
    );
  }

  const allowedMimes = new Set([
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
  ]);
  const mimeType = params.mimeType.toLowerCase().trim();
  if (!allowedMimes.has(mimeType)) {
    throw new HttpError(400, "unsupported_image_type");
  }

  // Strip optional data URL prefix if caller sent one
  const cleanBase64 = params.imageBase64
    .replace(/^data:[^;]+;base64,/, "")
    .trim();
  if (!cleanBase64 || cleanBase64.length < 100) {
    throw new HttpError(400, "invalid_image_data");
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            { text: RECEIPT_PROMPT },
            {
              inline_data: {
                mime_type: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
                data: cleanBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    logEvent("error", "gemini_receipt_parse_failed", {
      status: res.status,
      body: errBody.slice(0, 300),
    });
    throw new HttpError(502, "receipt_parse_failed");
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string; thought?: boolean }>;
      };
    }>;
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const jsonText =
    parts.find((p) => !p.thought && typeof p.text === "string")?.text ??
    parts[0]?.text;
  if (!jsonText) {
    throw new HttpError(502, "receipt_empty_response");
  }

  let parsed: { storeName?: unknown; items?: unknown };
  try {
    parsed = JSON.parse(jsonText) as { storeName?: unknown; items?: unknown };
  } catch {
    logEvent("error", "gemini_receipt_invalid_json", {
      snippet: jsonText.slice(0, 200),
    });
    throw new HttpError(502, "receipt_parse_failed");
  }

  const result = await normalizeParsedReceipt(householdId, parsed);
  logEvent("info", "receipt_parsed", {
    householdId,
    storeName: result.storeName,
    itemCount: result.items.length,
  });
  return result;
}

export async function applyReceiptBatchImport(
  householdId: string,
  userId: string,
  items: Array<{
    name: string;
    barcode?: string | null;
    quantity?: number;
    unit?: string | null;
    location?: string | null;
  }>,
  db?: Db,
): Promise<InventoryJoinedRow[]> {
  const saved: InventoryJoinedRow[] = [];

  for (const raw of items.slice(0, 100)) {
    const name = clampString(raw.name, 160);
    if (!name) continue;
    const qty =
      raw.quantity !== undefined && Number.isFinite(Number(raw.quantity))
        ? Math.min(99, Math.max(1, Math.round(Number(raw.quantity))))
        : 1;
    const location = clampString(raw.location, 40) ?? "auto";
    const barcode = clampString(raw.barcode, 64);

    if (barcode) {
      const item = await adjustHouseholdInventory(
        householdId,
        userId,
        { barcode, delta: qty, location, engine: "receipt" },
        db,
      );
      saved.push(item);
    } else {
      const item = await addManualPantryItem(
        householdId,
        userId,
        {
          name,
          quantity: qty,
          unit: clampString(raw.unit, 32),
          location,
          engine: "receipt",
        },
        db,
      );
      saved.push(item);
    }
  }

  logEvent("info", "receipt_batch_imported", {
    householdId,
    userId,
    count: saved.length,
  });
  return saved;
}
