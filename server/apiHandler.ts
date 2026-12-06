import type { IncomingMessage, ServerResponse } from "node:http";
import {
  clearSessionCookie,
  getAuthContext,
  handleAuthRequest,
  isBillingEnabled,
  isDevAuthEnabled,
  isGoogleAuthConfigured,
  type AuthContext,
} from "./auth.ts";
import {
  createCheckoutUrl,
  getCustomerPortalUrl,
  handleLemonSqueezyWebhook,
  hasYearlyPlan,
  isBillingConfigured,
} from "./billing.ts";
import { getDb, toGtin14Key } from "./db.ts";
import {
  createHouseholdInvite,
  getInvitePreview,
  joinHouseholdByInvite,
  listHouseholdMembers,
  removeOrLeaveHousehold,
  revokeHouseholdInvites,
} from "./households.ts";
import { handleMcpRequest } from "./mcp.ts";
import {
  createUserApiToken,
  handleMcpOAuthRequest,
  listConnectedOAuthApps,
  listUserApiTokens,
  revokeConnectedOAuthApp,
  revokeUserApiToken,
} from "./mcpAuth.ts";
import {
  addManualPantryItem,
  adjustHouseholdInventory,
  getInventoryJoined,
  listHouseholdInventory,
  listShoppingItems,
  lookupProductForHousehold,
  type ProductRow,
} from "./pantry.ts";
import {
  applyReceiptBatchImport,
  isReceiptScannerConfigured,
  parseReceiptImage,
} from "./receipts.ts";
import {
  HttpError,
  applySecurityHeaders,
  checkRateLimit,
  clampString,
  getClientIp,
  getRequestOrigin,
  logEvent,
  readJsonBody,
  sendJson,
  verifySameOrigin,
} from "./security.ts";

async function requireAuth(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<AuthContext | null> {
  const auth = await getAuthContext(req);
  if (!auth) {
    sendJson(res, 401, { error: "unauthorized" });
    return null;
  }
  return auth;
}

async function requireActiveEntitlement(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<AuthContext | null> {
  const auth = await requireAuth(req, res);
  if (!auth) {
    return null;
  }
  if (!auth.entitlement.hasAccess) {
    sendJson(res, 402, {
      error: "subscription_required",
      entitlement: auth.entitlement,
    });
    return null;
  }
  return auth;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // Handle MCP OAuth 2.1 metadata/endpoints & Streamable HTTP /mcp first
  if (await handleMcpOAuthRequest(req, res)) {
    return true;
  }
  if (await handleMcpRequest(req, res)) {
    return true;
  }

  applySecurityHeaders(req, res);

  const urlStr = req.url ?? "";
  if (urlStr.startsWith("/auth/")) {
    return handleAuthRequest(req, res);
  }
  if (!urlStr.startsWith("/api/")) {
    return false;
  }

  const url = new URL(urlStr, "http://localhost");
  const pathname = url.pathname;
  const method = req.method ?? "GET";
  const ip = getClientIp(req);

  try {
    // Webhook endpoint uses HMAC signature verification instead of cookies/CSRF
    if (method === "POST" && pathname === "/api/billing/webhook") {
      const rl = checkRateLimit(`webhook:${ip}`, 120, 60_000);
      if (!rl.allowed) {
        sendJson(
          res,
          429,
          { error: "rate_limited" },
          { "Retry-After": String(rl.retryAfterSec) },
        );
        return true;
      }
      await handleLemonSqueezyWebhook(req, res);
      return true;
    }

    // Same-origin CSRF check on all other mutating API requests
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      if (!verifySameOrigin(req)) {
        sendJson(res, 403, { error: "csrf_rejected" });
        return true;
      }
      const rl = checkRateLimit(`mutate:${ip}`, 120, 60_000);
      if (!rl.allowed) {
        sendJson(
          res,
          429,
          { error: "rate_limited" },
          { "Retry-After": String(rl.retryAfterSec) },
        );
        return true;
      }
    }

    // Public catalog health (no user data exposed)
    if (method === "GET" && pathname === "/api/health") {
      const db = getDb();
      const productRow = (await db
        .prepare("SELECT COUNT(*) AS count FROM products")
        .get()) as { count: number };
      const chainRow = (await db
        .prepare("SELECT COUNT(*) AS count FROM chains WHERE product_count > 0")
        .get()) as { count: number };
      const chains = (await db
        .prepare("SELECT slug, name_he FROM chains")
        .all()) as Array<{ slug: string; name_he: string }>;
      const chainMap: Record<string, string> = {};
      for (const c of chains) {
        chainMap[c.slug] = c.name_he;
      }
      sendJson(res, 200, {
        ok: true,
        productCount: productRow.count,
        chainCount: chainRow.count,
        chains: chainMap,
        googleAuthConfigured: isGoogleAuthConfigured(),
        billingEnabled: isBillingEnabled(),
        billingConfigured: isBillingConfigured(),
        hasYearlyPlan: hasYearlyPlan(),
        receiptScannerConfigured: isReceiptScannerConfigured(),
        devAuthEnabled: isDevAuthEnabled(),
      });
      return true;
    }

    // Public invite preview (for landing screen before Google Sign-In)
    if (method === "GET" && pathname.startsWith("/api/household/invite/")) {
      const code = decodeURIComponent(
        pathname.slice("/api/household/invite/".length),
      ).trim();
      const preview = await getInvitePreview(code);
      if (!preview) {
        sendJson(res, 404, { error: "invite_invalid_or_expired" });
        return true;
      }
      sendJson(res, 200, { invite: preview });
      return true;
    }

    // Session & personal profile bootstrap
    if (method === "GET" && pathname === "/api/me") {
      const auth = await getAuthContext(req);
      const flags = {
        googleAuthConfigured: isGoogleAuthConfigured(),
        billingEnabled: isBillingEnabled(),
        billingConfigured: isBillingConfigured(),
        hasYearlyPlan: hasYearlyPlan(),
        receiptScannerConfigured: isReceiptScannerConfigured(),
        devAuthEnabled: isDevAuthEnabled(),
      };

      if (!auth) {
        sendJson(res, 200, { authenticated: false, ...flags });
        return true;
      }

      const db = getDb();
      const stats = (await db
        .prepare(
          `SELECT
             COUNT(*) AS "totalItems",
             SUM(CASE WHEN quantity > 0 THEN 1 ELSE 0 END) AS "inStockCount",
             SUM(CASE WHEN quantity <= min_quantity THEN 1 ELSE 0 END) AS "lowStockCount"
           FROM inventory_items
           WHERE household_id = ?`,
        )
        .get(auth.household.id)) as {
        totalItems: number;
        inStockCount: number | null;
        lowStockCount: number | null;
      };

      sendJson(res, 200, {
        authenticated: true,
        user: {
          id: auth.user.id,
          email: auth.user.email,
          name: auth.user.name,
          avatarUrl: auth.user.avatar_url,
          createdAt: auth.user.created_at,
        },
        household: {
          id: auth.household.id,
          name: auth.household.name,
          role: auth.household.role,
        },
        entitlement: auth.entitlement,
        stats: {
          totalItems: Number(stats.totalItems ?? 0),
          inStockCount: Number(stats.inStockCount ?? 0),
          lowStockCount: Number(stats.lowStockCount ?? 0),
        },
        ...flags,
      });
      return true;
    }

    // ---- Account, Household Sharing & MCP API Token routes ----

    if (method === "PATCH" && pathname === "/api/household") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const body = await readJsonBody(req);
      const name = clampString(body.name, 60);
      if (!name) {
        sendJson(res, 400, { error: "household_name_required" });
        return true;
      }
      await getDb()
        .prepare("UPDATE households SET name = ? WHERE id = ?")
        .run(name, auth.household.id);
      sendJson(res, 200, { ok: true, household: { ...auth.household, name } });
      return true;
    }

    if (method === "GET" && pathname === "/api/household/members") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const data = await listHouseholdMembers(
        auth.household.id,
        getRequestOrigin(req),
      );
      sendJson(res, 200, data);
      return true;
    }

    if (method === "POST" && pathname === "/api/household/invite") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const invite = await createHouseholdInvite(auth, getRequestOrigin(req));
      sendJson(res, 200, { invite });
      return true;
    }

    if (method === "DELETE" && pathname === "/api/household/invite") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      await revokeHouseholdInvites(auth.household.id);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === "POST" && pathname === "/api/household/join") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const body = await readJsonBody(req);
      const code = clampString(body.code, 64);
      if (!code) {
        sendJson(res, 400, { error: "invite_code_required" });
        return true;
      }
      const mergeItems = body.mergeItems !== false;
      const result = await joinHouseholdByInvite(auth, code, mergeItems);
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (method === "DELETE" && pathname.startsWith("/api/household/members/")) {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const targetUserId = decodeURIComponent(
        pathname.slice("/api/household/members/".length),
      ).trim();
      if (!targetUserId) {
        sendJson(res, 400, { error: "missing_user_id" });
        return true;
      }
      await removeOrLeaveHousehold(auth, targetUserId);
      sendJson(res, 200, { ok: true });
      return true;
    }

    // Personal MCP API Tokens & Connected OAuth AI Apps
    if (method === "GET" && pathname === "/api/tokens") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      sendJson(res, 200, {
        tokens: await listUserApiTokens(auth.user.id),
        connectedApps: await listConnectedOAuthApps(auth.user.id),
        mcpUrl: `${getRequestOrigin(req)}/mcp`,
      });
      return true;
    }

    if (method === "DELETE" && pathname.startsWith("/api/mcp/connections/")) {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const clientId = decodeURIComponent(
        pathname.slice("/api/mcp/connections/".length),
      ).trim();
      if (!clientId) {
        sendJson(res, 400, { error: "missing_client_id" });
        return true;
      }
      await revokeConnectedOAuthApp(auth.user.id, clientId);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === "POST" && pathname === "/api/tokens") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const body = await readJsonBody(req);
      const name = clampString(body.name, 50) ?? "AI Assistant";
      const created = await createUserApiToken(auth, name);
      sendJson(res, 201, created);
      return true;
    }

    if (method === "DELETE" && pathname.startsWith("/api/tokens/")) {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const tokenId = decodeURIComponent(
        pathname.slice("/api/tokens/".length),
      ).trim();
      if (!tokenId) {
        sendJson(res, 400, { error: "missing_token_id" });
        return true;
      }
      await revokeUserApiToken(auth.user.id, tokenId);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === "GET" && pathname === "/api/account/export") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const items = await listHouseholdInventory(auth.household.id);
      const payload = {
        exportedAt: new Date().toISOString(),
        user: {
          email: auth.user.email,
          name: auth.user.name,
          createdAt: auth.user.created_at,
        },
        household: {
          name: auth.household.name,
        },
        items,
      };
      sendJson(res, 200, payload, {
        "Content-Disposition": 'attachment; filename="altikne-export.json"',
      });
      return true;
    }

    if (method === "DELETE" && pathname === "/api/account") {
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const db = getDb();
      await db.prepare("DELETE FROM users WHERE id = ?").run(auth.user.id);
      clearSessionCookie(req, res);
      logEvent("info", "account_deleted", { userId: auth.user.id });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === "POST" && pathname === "/api/billing/checkout") {
      if (!isBillingEnabled()) {
        sendJson(res, 404, { error: "billing_disabled" });
        return true;
      }
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const rl = checkRateLimit(`checkout:${auth.user.id}`, 10, 10 * 60_000);
      if (!rl.allowed) {
        sendJson(
          res,
          429,
          { error: "rate_limited" },
          { "Retry-After": String(rl.retryAfterSec) },
        );
        return true;
      }
      const body = await readJsonBody(req);
      const plan = body.plan === "yearly" ? "yearly" : "monthly";
      const checkoutUrl = await createCheckoutUrl(auth, req, plan);
      sendJson(res, 200, { url: checkoutUrl });
      return true;
    }

    if (method === "POST" && pathname === "/api/billing/portal") {
      if (!isBillingEnabled()) {
        sendJson(res, 404, { error: "billing_disabled" });
        return true;
      }
      const auth = await requireAuth(req, res);
      if (!auth) return true;
      const portalUrl = await getCustomerPortalUrl(auth);
      sendJson(res, 200, { url: portalUrl });
      return true;
    }

    // ---- Entitlement-protected Pantry & Catalog routes ----

    if (method === "GET" && pathname.startsWith("/api/products/")) {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const rawBarcode = decodeURIComponent(
        pathname.slice("/api/products/".length),
      )
        .trim()
        .slice(0, 64);
      if (!rawBarcode) {
        sendJson(res, 400, { error: "missing_barcode" });
        return true;
      }
      const product = await lookupProductForHousehold(auth.household.id, rawBarcode);
      if (!product) {
        sendJson(res, 404, { error: "not_found", barcode: rawBarcode });
        return true;
      }
      const inventory =
        (await getInventoryJoined(auth.household.id, product.gtin14)) ?? null;
      sendJson(res, 200, { ...product, inventory });
      return true;
    }

    if (method === "POST" && pathname === "/api/products") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const body = await readJsonBody(req);
      const barcode = clampString(body.barcode, 64);
      const name = clampString(body.name, 160);
      if (!barcode || !name) {
        sendJson(res, 400, { error: "barcode_and_name_required" });
        return true;
      }
      const gtin14 = toGtin14Key(barcode);
      const manufacturer = clampString(body.manufacturer, 120);
      const quantity = clampString(body.quantity, 40);
      const unit = clampString(body.unit, 40);
      const source = clampString(body.source, 40) ?? "user";
      const now = new Date().toISOString();
      const db = getDb();

      if (source === "openfoodfacts") {
        await db.prepare(
          `INSERT INTO products (gtin14, barcode, name, manufacturer, quantity, unit, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'openfoodfacts', ?)
           ON CONFLICT DO NOTHING`,
        ).run(gtin14, barcode, name, manufacturer, quantity, unit, now);
      } else {
        await db.prepare(
          `INSERT INTO user_products (household_id, gtin14, barcode, name, manufacturer, quantity, unit, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(household_id, gtin14) DO UPDATE SET
             name = excluded.name,
             manufacturer = COALESCE(excluded.manufacturer, user_products.manufacturer),
             quantity = COALESCE(excluded.quantity, user_products.quantity),
             unit = COALESCE(excluded.unit, user_products.unit),
             updated_at = excluded.updated_at`,
        ).run(
          auth.household.id,
          gtin14,
          barcode,
          name,
          manufacturer,
          quantity,
          unit,
          now,
        );
      }

      const saved: ProductRow = {
        gtin14,
        barcode,
        name,
        manufacturer,
        quantity,
        unit,
        source: source === "openfoodfacts" ? "openfoodfacts" : "user",
        updated_at: now,
      };
      sendJson(res, 200, saved);
      return true;
    }

    if (method === "GET" && pathname === "/api/inventory") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;
      sendJson(res, 200, { items: await listHouseholdInventory(auth.household.id) });
      return true;
    }

    // Supermarket receipt photo -> parsed grocery items (Gemini Vision)
    if (method === "POST" && pathname === "/api/receipts/parse") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const rl = checkRateLimit(
        `receipt:${auth.user.id}`,
        15,
        60 * 60_000,
      );
      if (!rl.allowed) {
        sendJson(
          res,
          429,
          { error: "rate_limited" },
          { "Retry-After": String(rl.retryAfterSec) },
        );
        return true;
      }

      const body = await readJsonBody(req, 4 * 1024 * 1024);
      const imageBase64 =
        typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      const mimeType =
        typeof body.mimeType === "string" ? body.mimeType : "image/jpeg";
      const parsed = await parseReceiptImage(auth.household.id, {
        imageBase64,
        mimeType,
      });
      sendJson(res, 200, parsed);
      return true;
    }

    // Batch import confirmed receipt items into household inventory
    if (method === "POST" && pathname === "/api/inventory/batch") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const body = await readJsonBody(req, 128 * 1024);
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0) {
        sendJson(res, 400, { error: "items_required" });
        return true;
      }
      const db = getDb();
      const saved = await db.transaction((tx) =>
        applyReceiptBatchImport(
          auth.household.id,
          auth.user.id,
          rawItems as Array<{
            name: string;
            barcode?: string | null;
            quantity?: number;
            unit?: string | null;
            location?: string | null;
          }>,
          tx,
        ),
      );
      sendJson(res, 200, { importedCount: saved.length, items: saved });
      return true;
    }

    // Non-barcode item quick-add (produce, eggs, herbs, etc.)
    if (method === "POST" && pathname === "/api/inventory/manual") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const body = await readJsonBody(req);
      const name = clampString(body.name, 160);
      if (!name) {
        sendJson(res, 400, { error: "name_required" });
        return true;
      }
      const quantity =
        body.quantity !== undefined && Number.isFinite(Number(body.quantity))
          ? Math.min(999, Math.max(0, Number(body.quantity)))
          : 1;
      const item = await addManualPantryItem(auth.household.id, auth.user.id, {
        name,
        quantity,
        unit: clampString(body.unit, 32),
        location: clampString(body.location, 40) ?? "auto",
        minQuantity:
          body.minQuantity !== undefined &&
          Number.isFinite(Number(body.minQuantity))
            ? Number(body.minQuantity)
            : undefined,
        expiryDate:
          body.expiryDate !== undefined
            ? clampString(body.expiryDate, 20)
            : undefined,
        notes:
          body.notes !== undefined ? clampString(body.notes, 300) : undefined,
        engine: "manual-item",
      });
      sendJson(res, 200, { item });
      return true;
    }

    if (method === "POST" && pathname === "/api/inventory/adjust") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const body = await readJsonBody(req);
      const barcode = clampString(body.barcode, 64);
      const delta = Number(body.delta ?? 1);
      if (!barcode || !Number.isFinite(delta) || Math.abs(delta) > 1000) {
        sendJson(res, 400, { error: "valid_barcode_and_delta_required" });
        return true;
      }

      const item = await adjustHouseholdInventory(auth.household.id, auth.user.id, {
        barcode,
        delta,
        location: clampString(body.location, 40) ?? undefined,
        minQuantity:
          body.minQuantity !== undefined &&
          Number.isFinite(Number(body.minQuantity))
            ? Number(body.minQuantity)
            : undefined,
        expiryDate:
          body.expiryDate !== undefined
            ? clampString(body.expiryDate, 20)
            : undefined,
        notes:
          body.notes !== undefined ? clampString(body.notes, 300) : undefined,
        engine: clampString(body.engine, 32),
        ms:
          body.ms !== undefined && Number.isFinite(Number(body.ms))
            ? Math.round(Number(body.ms))
            : null,
      });

      sendJson(res, 200, { item });
      return true;
    }

    if (
      (method === "PATCH" || method === "DELETE") &&
      pathname.startsWith("/api/inventory/")
    ) {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;

      const rawBarcode = decodeURIComponent(
        pathname.slice("/api/inventory/".length),
      )
        .trim()
        .slice(0, 64);
      if (!rawBarcode) {
        sendJson(res, 400, { error: "missing_barcode" });
        return true;
      }
      const gtin14 = toGtin14Key(rawBarcode);
      const db = getDb();

      if (method === "DELETE") {
        await db.prepare(
          `DELETE FROM inventory_items
           WHERE household_id = ? AND (gtin14 = ? OR barcode = ?)`,
        ).run(auth.household.id, gtin14, rawBarcode);
        sendJson(res, 200, { ok: true });
        return true;
      }

      const body = await readJsonBody(req);
      const existing = (await db
        .prepare(
          `SELECT * FROM inventory_items
           WHERE household_id = ? AND (gtin14 = ? OR barcode = ?)
           LIMIT 1`,
        )
        .get(auth.household.id, gtin14, rawBarcode)) as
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
          ? Math.min(9999, Math.max(0, Number(body.quantity)))
          : existing.quantity;
      const minQuantity =
        body.min_quantity !== undefined &&
        Number.isFinite(Number(body.min_quantity))
          ? Math.min(999, Math.max(0, Number(body.min_quantity)))
          : existing.min_quantity;
      const location = clampString(body.location, 40) ?? existing.location;
      const expiryDate =
        body.expiry_date !== undefined
          ? clampString(body.expiry_date, 20)
          : existing.expiry_date;
      const notes =
        body.notes !== undefined
          ? clampString(body.notes, 300)
          : existing.notes;
      const now = new Date().toISOString();

      await db.prepare(
        `UPDATE inventory_items
         SET quantity = ?, min_quantity = ?, location = ?, expiry_date = ?, notes = ?, updated_at = ?
         WHERE household_id = ? AND gtin14 = ?`,
      ).run(
        quantity,
        minQuantity,
        location,
        expiryDate,
        notes,
        now,
        auth.household.id,
        existing.gtin14,
      );

      const item = await getInventoryJoined(auth.household.id, existing.gtin14);
      sendJson(res, 200, { item });
      return true;
    }

    if (method === "GET" && pathname === "/api/shopping-list") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;
      sendJson(res, 200, { items: await listShoppingItems(auth.household.id) });
      return true;
    }

    if (method === "POST" && pathname === "/api/scan-log") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;
      const body = await readJsonBody(req);
      logEvent("info", "barcode_scanned", {
        householdId: auth.household.id,
        barcode: clampString(body.barcode, 64),
        engine: clampString(body.engine, 32),
        ms: Number.isFinite(Number(body.ms)) ? Math.round(Number(body.ms)) : 0,
        found: Boolean(body.productName),
      });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === "GET" && pathname === "/api/scan-log") {
      const auth = await requireActiveEntitlement(req, res);
      if (!auth) return true;
      const rows = (await getDb()
        .prepare(
          `SELECT barcode, delta, engine, ms, ts
           FROM scan_events
           WHERE household_id = ?
           ORDER BY ts DESC
           LIMIT 50`,
        )
        .all(auth.household.id));
      sendJson(res, 200, { scans: rows });
      return true;
    }

    sendJson(res, 404, { error: "unknown_endpoint" });
    return true;
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.code });
      return true;
    }
    logEvent("error", "api_unhandled_error", {
      method,
      pathname,
      message: err instanceof Error ? err.message : String(err),
    });
    sendJson(res, 500, { error: "internal_error" });
    return true;
  }
}
