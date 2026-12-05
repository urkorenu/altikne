import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, describe, it } from "node:test";
import { handleApiRequest } from "../apiHandler.ts";
import { closeDb, getDb } from "../db.ts";
import { normalizeParsedReceipt } from "../receipts.ts";
import { resetRateLimitsForTests } from "../security.ts";

let tmpDir: string;

async function req(
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    rawBody?: string;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const headers: Record<string, string> = {
    host: "pantry.test",
  };
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  if (options.cookie) {
    headers.cookie = options.cookie;
  }

  let bodyBuf = Buffer.alloc(0);
  if (options.rawBody !== undefined) {
    bodyBuf = Buffer.from(options.rawBody, "utf8");
  } else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    bodyBuf = Buffer.from(JSON.stringify(options.body), "utf8");
  }

  const stream = Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []) as unknown as IncomingMessage;
  stream.url = pathname;
  stream.method = options.method ?? "GET";
  stream.headers = headers;
  (stream as unknown as { socket: { remoteAddress: string; encrypted: boolean } }).socket = {
    remoteAddress: "127.0.0.1",
    encrypted: false,
  };

  const resHeaders = new Map<string, string | string[]>();
  const chunks: Buffer[] = [];
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader(name: string, value: string | string[]) {
      resHeaders.set(name.toLowerCase(), value);
    },
    getHeader(name: string) {
      return resHeaders.get(name.toLowerCase());
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    },
  } as unknown as ServerResponse;

  const handled = await handleApiRequest(stream, res);
  assert.equal(handled, true, `Expected ${pathname} to be handled`);

  const text = Buffer.concat(chunks).toString("utf8");
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json response
  }

  const setCookieRaw = resHeaders.get("set-cookie");
  const setCookieStr = Array.isArray(setCookieRaw)
    ? setCookieRaw[0] ?? ""
    : setCookieRaw ?? "";
  const cookiePair = setCookieStr ? setCookieStr.split(";")[0] : "";

  return {
    status: statusCode,
    headers: {
      get(name: string) {
        const val = resHeaders.get(name.toLowerCase());
        if (val === undefined) return null;
        return Array.isArray(val) ? val.join(", ") : val;
      },
    },
    text,
    json,
    cookie: cookiePair,
  };
}

function signWebhook(body: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

describe("Production API, Multi-Tenancy, Security & Billing", () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pantry-test-"));
    process.env.DATA_DIR = tmpDir;
    process.env.NODE_ENV = "test";
    process.env.ALLOW_DEV_LOGIN = "1";
    process.env.LEMONSQUEEZY_WEBHOOK_SECRET = "test_webhook_secret_123";
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;

    // Seed a legacy single-tenant DB first to verify safe auto-migration!
    const legacyDb = new DatabaseSync(path.join(tmpDir, "pantry.db"));
    legacyDb.exec(`
      CREATE TABLE inventory_items (
        gtin14 TEXT PRIMARY KEY,
        barcode TEXT NOT NULL,
        quantity REAL NOT NULL DEFAULT 0,
        min_quantity REAL NOT NULL DEFAULT 1,
        location TEXT NOT NULL DEFAULT 'מזווה',
        expiry_date TEXT,
        notes TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE scan_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gtin14 TEXT,
        barcode TEXT NOT NULL,
        delta REAL NOT NULL,
        engine TEXT,
        ms INTEGER,
        ts TEXT NOT NULL
      );
      INSERT INTO inventory_items (gtin14, barcode, quantity, updated_at)
      VALUES ('07290000000017', '7290000000017', 3, '2026-01-01T00:00:00Z');
    `);
    legacyDb.close();

    const db = getDb();
    db.prepare(
      `INSERT INTO chains (slug, name, name_he, product_count) VALUES ('shufersal', 'Shufersal', 'שופרסל', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO products (gtin14, barcode, name, manufacturer, quantity, unit, source, updated_at)
       VALUES ('07290000000017', '7290000000017', 'חלב תנובה 3%', 'תנובה', '1', 'ליטר', 'shufersal', ?)`,
    ).run(new Date().toISOString());
  });

  beforeEach(() => {
    resetRateLimitsForTests();
  });

  after(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("migrates legacy single-tenant DB cleanly while preserving backup table", () => {
    const db = getDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    assert.ok(names.some((n) => n.startsWith("inventory_items_legacy_")));
    assert.ok(names.includes("users"));
    assert.ok(names.includes("households"));
    assert.ok(names.includes("subscriptions"));
  });

  it("blocks unauthenticated access to pantry endpoints and scan logs", async () => {
    const me = await req("/api/me");
    assert.equal(me.status, 200);
    assert.equal((me.json as { authenticated: boolean }).authenticated, false);

    const inv = await req("/api/inventory");
    assert.equal(inv.status, 401);

    const scanLog = await req("/api/scan-log");
    assert.equal(scanLog.status, 401);

    assert.equal(me.headers.get("x-content-type-options"), "nosniff");
    assert.equal(me.headers.get("x-frame-options"), "DENY");
  });

  it("isolates inventory and custom products between different users", async () => {
    const aliceLogin = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "alice@example.com", name: "Alice" },
    });
    assert.equal(aliceLogin.status, 200);
    assert.ok(aliceLogin.cookie.startsWith("pantry_session="));

    const bobLogin = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "bob@example.com", name: "Bob" },
    });
    assert.equal(bobLogin.status, 200);
    assert.ok(bobLogin.cookie.startsWith("pantry_session="));

    // Alice adds an official catalog item and overrides its name for her household
    const adj = await req("/api/inventory/adjust", {
      method: "POST",
      cookie: aliceLogin.cookie,
      body: { barcode: "7290000000017", delta: 2, location: "מקרר" },
    });
    assert.equal(adj.status, 200);

    const override = await req("/api/products", {
      method: "POST",
      cookie: aliceLogin.cookie,
      body: { barcode: "7290000000017", name: "החלב של אליס", source: "user" },
    });
    assert.equal(override.status, 200);

    // Alice sees her custom name and her 2 items
    const aliceInv = await req("/api/inventory", { cookie: aliceLogin.cookie });
    assert.equal(aliceInv.status, 200);
    const aliceItems = (
      aliceInv.json as { items: Array<{ name: string; quantity: number }> }
    ).items;
    assert.equal(aliceItems.length, 1);
    assert.equal(aliceItems[0].name, "החלב של אליס");
    assert.equal(aliceItems[0].quantity, 2);

    // Bob sees an empty inventory AND still sees the official Shufersal name!
    const bobInv = await req("/api/inventory", { cookie: bobLogin.cookie });
    assert.equal(bobInv.status, 200);
    assert.equal((bobInv.json as { items: unknown[] }).items.length, 0);

    const bobProd = await req("/api/products/7290000000017", {
      cookie: bobLogin.cookie,
    });
    assert.equal(bobProd.status, 200);
    assert.equal((bobProd.json as { name: string }).name, "חלב תנובה 3%");
  });

  it("grants full free access when BILLING_ENABLED is off", async () => {
    delete process.env.BILLING_ENABLED;

    const freeUser = await req("/auth/dev-login", {
      method: "POST",
      body: {
        email: "friend@example.com",
        name: "Friend",
        expiredTrial: true,
      },
    });
    assert.equal(freeUser.status, 200);

    const me = await req("/api/me", { cookie: freeUser.cookie });
    assert.equal(me.status, 200);
    const body = me.json as {
      billingEnabled: boolean;
      entitlement: { status: string; hasAccess: boolean };
    };
    assert.equal(body.billingEnabled, false);
    assert.equal(body.entitlement.status, "free");
    assert.equal(body.entitlement.hasAccess, true);

    const inv = await req("/api/inventory", { cookie: freeUser.cookie });
    assert.equal(inv.status, 200);

    const checkout = await req("/api/billing/checkout", {
      method: "POST",
      cookie: freeUser.cookie,
      body: { plan: "monthly" },
    });
    assert.equal(checkout.status, 404);
  });

  it("enforces 402 paywall after trial expiry and unlocks via verified Lemon Squeezy webhook when BILLING_ENABLED=1", async () => {
    process.env.BILLING_ENABLED = "1";
    try {
      const expiredLogin = await req("/auth/dev-login", {
        method: "POST",
        body: {
          email: "expired@example.com",
          name: "Expired User",
          expiredTrial: true,
        },
      });
      assert.equal(expiredLogin.status, 200);
      const userId = (expiredLogin.json as { userId: string }).userId;

      // Pantry endpoints return 402 subscription_required
      const blocked = await req("/api/inventory", { cookie: expiredLogin.cookie });
      assert.equal(blocked.status, 402);
      assert.equal(
        (blocked.json as { error: string }).error,
        "subscription_required",
      );

      // Personal export still works even when expired
      const exp = await req("/api/account/export", { cookie: expiredLogin.cookie });
      assert.equal(exp.status, 200);

      // Webhook with bad signature is rejected
      const webhookPayload = JSON.stringify({
        meta: {
          event_name: "subscription_created",
          custom_data: { user_id: userId },
        },
        data: {
          id: "sub_999",
          attributes: {
            customer_id: "cust_111",
            variant_id: "var_1",
            user_email: "expired@example.com",
            status: "active",
            renews_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
            ends_at: null,
            updated_at: "2026-11-29T18:00:00Z",
            urls: {
              customer_portal: "https://store.lemonsqueezy.com/billing/test",
            },
          },
        },
      });

      const badSig = await req("/api/billing/webhook", {
        method: "POST",
        rawBody: webhookPayload,
        headers: {
          "content-type": "application/json",
          "x-signature": "deadbeef",
        },
      });
      assert.equal(badSig.status, 401);

      // Valid HMAC-signed webhook activates subscription
      const sig = signWebhook(webhookPayload, "test_webhook_secret_123");
      const goodHook = await req("/api/billing/webhook", {
        method: "POST",
        rawBody: webhookPayload,
        headers: {
          "content-type": "application/json",
          "x-signature": sig,
        },
      });
      assert.equal(goodHook.status, 200);

      // Duplicate webhook is safely deduplicated
      const dupHook = await req("/api/billing/webhook", {
        method: "POST",
        rawBody: webhookPayload,
        headers: {
          "content-type": "application/json",
          "x-signature": sig,
        },
      });
      assert.equal(dupHook.status, 200);
      assert.equal((dupHook.json as { duplicate?: boolean }).duplicate, true);

      // User now has full access
      const meAfter = await req("/api/me", { cookie: expiredLogin.cookie });
      assert.equal(
        (meAfter.json as { entitlement: { status: string; hasAccess: boolean } })
          .entitlement.status,
        "active",
      );
      const unlocked = await req("/api/inventory", { cookie: expiredLogin.cookie });
      assert.equal(unlocked.status, 200);
    } finally {
      delete process.env.BILLING_ENABLED;
    }
  });

  it("enforces CSRF origin check, payload size limit, and permanent account deletion", async () => {
    const login = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "sec@example.com", name: "Sec User" },
    });
    assert.equal(login.status, 200);

    // Cross-origin mutation rejected
    const csrfRes = await req("/api/inventory/adjust", {
      method: "POST",
      cookie: login.cookie,
      headers: { origin: "https://evil.example" },
      body: { barcode: "7290000000017", delta: 1 },
    });
    assert.equal(csrfRes.status, 403);
    assert.equal((csrfRes.json as { error: string }).error, "csrf_rejected");

    // Oversized body (> 64KB) rejected with 413
    const huge = "x".repeat(70 * 1024);
    const bigRes = await req("/api/household", {
      method: "PATCH",
      cookie: login.cookie,
      body: { name: huge },
    });
    assert.equal(bigRes.status, 413);

    // Account deletion removes user and invalidates session
    const delRes = await req("/api/account", {
      method: "DELETE",
      cookie: login.cookie,
    });
    assert.equal(delRes.status, 200);

    const afterDel = await req("/api/me", { cookie: login.cookie });
    assert.equal(
      (afterDel.json as { authenticated: boolean }).authenticated,
      false,
    );
  });

  it("auto-infers storage locations and adds non-barcode items", async () => {
    const login = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "chef@example.com", name: "Chef" },
    });
    assert.equal(login.status, 200);

    // Official milk barcode with auto location -> מקרר
    const milk = await req("/api/inventory/adjust", {
      method: "POST",
      cookie: login.cookie,
      body: { barcode: "7290000000017", delta: 1, location: "אוטומטי" },
    });
    assert.equal(milk.status, 200);
    assert.equal(
      (milk.json as { item: { location: string } }).item.location,
      "מקרר",
    );

    // Non-barcode items: frozen -> מקפיא, produce -> מקרר, dry -> מזווה
    const ice = await req("/api/inventory/manual", {
      method: "POST",
      cookie: login.cookie,
      body: { name: "גלידת וניל", quantity: 1, location: "אוטומטי" },
    });
    assert.equal(ice.status, 200);
    assert.equal((ice.json as { item: { location: string } }).item.location, "מקפיא");

    const tom = await req("/api/inventory/manual", {
      method: "POST",
      cookie: login.cookie,
      body: { name: "עגבניות", quantity: 6, location: "אוטומטי" },
    });
    assert.equal(tom.status, 200);
    assert.equal((tom.json as { item: { location: string; quantity: number } }).item.location, "מקרר");
    assert.equal((tom.json as { item: { quantity: number } }).item.quantity, 6);

    // Adding same non-barcode item again increments existing entry instead of duplicating
    const tom2 = await req("/api/inventory/manual", {
      method: "POST",
      cookie: login.cookie,
      body: { name: "עגבניות", quantity: 4 },
    });
    assert.equal(tom2.status, 200);
    assert.equal((tom2.json as { item: { quantity: number } }).item.quantity, 10);
  });

  it("supports family household invite, item merge, shared access, and leaving", async () => {
    const owner = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "dana@example.com", name: "Dana" },
    });
    const partner = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "yossi@example.com", name: "Yossi" },
    });

    await req("/api/inventory/manual", {
      method: "POST",
      cookie: owner.cookie,
      body: { name: "טחינה", quantity: 1 },
    });
    await req("/api/inventory/manual", {
      method: "POST",
      cookie: partner.cookie,
      body: { name: "פסטה", quantity: 2 },
    });

    const invRes = await req("/api/household/invite", {
      method: "POST",
      cookie: owner.cookie,
    });
    assert.equal(invRes.status, 200);
    const code = (invRes.json as { invite: { code: string } }).invite.code;

    // Public invite preview works without auth
    const preview = await req(`/api/household/invite/${code}`);
    assert.equal(preview.status, 200);
    assert.equal((preview.json as { invite: { ownerName: string } }).invite.ownerName, "Dana");

    // Partner joins with mergeItems=true
    const joinRes = await req("/api/household/join", {
      method: "POST",
      cookie: partner.cookie,
      body: { code, mergeItems: true },
    });
    assert.equal(joinRes.status, 200);

    // Both see both items now!
    const sharedInv = await req("/api/inventory", { cookie: owner.cookie });
    const names = (sharedInv.json as { items: Array<{ name: string }> }).items
      .map((i) => i.name)
      .sort();
    assert.deepEqual(names, ["טחינה", "פסטה"]);

    // Partner can leave and gets a fresh personal household
    const partnerMe = await req("/api/me", { cookie: partner.cookie });
    const partnerId = (partnerMe.json as { user: { id: string } }).user.id;
    const leaveRes = await req(`/api/household/members/${partnerId}`, {
      method: "DELETE",
      cookie: partner.cookie,
    });
    assert.equal(leaveRes.status, 200);

    const partnerAfter = await req("/api/inventory", { cookie: partner.cookie });
    assert.equal((partnerAfter.json as { items: unknown[] }).items.length, 0);
  });

  it("serves MCP via Personal API Token and full OAuth 2.1 + PKCE flow", async () => {
    const login = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "mcpuser@example.com", name: "MCP User" },
    });
    await req("/api/inventory/manual", {
      method: "POST",
      cookie: login.cookie,
      body: { name: "ביצים", quantity: 12, location: "מקרר" },
    });

    // Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header
    const unauth = await req("/mcp", {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    assert.equal(unauth.status, 401);
    assert.ok(
      unauth.headers
        .get("www-authenticate")
        ?.includes("/.well-known/oauth-protected-resource"),
    );

    // Discovery metadata endpoints
    const prMeta = await req("/.well-known/oauth-protected-resource");
    assert.equal(prMeta.status, 200);
    const asMeta = await req("/.well-known/oauth-authorization-server");
    assert.equal(asMeta.status, 200);

    // 1) Personal API Token flow
    const tokRes = await req("/api/tokens", {
      method: "POST",
      cookie: login.cookie,
      body: { name: "Gemini CLI" },
    });
    assert.equal(tokRes.status, 201);
    const rawToken = (tokRes.json as { token: string; info: { id: string } }).token;
    const tokId = (tokRes.json as { info: { id: string } }).info.id;

    const initRes = await req("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}` },
      body: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    assert.equal(initRes.status, 200);
    assert.equal(
      (initRes.json as { result: { serverInfo: { name: string } } }).result.serverInfo.name,
      "altikne-pantry",
    );

    const pantryCall = await req("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}` },
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_pantry", arguments: {} },
      },
    });
    assert.equal(pantryCall.status, 200);
    assert.equal(
      (pantryCall.json as { result: { structuredContent: { totalItems: number } } })
        .result.structuredContent.totalItems,
      1,
    );

    // Add to shopping list via MCP tool
    const shopAdd = await req("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}` },
      body: {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "add_to_shopping_list",
          arguments: { name: "שמנת מתוקה" },
        },
      },
    });
    assert.equal(shopAdd.status, 200);

    // Single-URL ?key= auth works without Authorization header
    const queryKeyMcp = await req(`/mcp?key=${encodeURIComponent(rawToken)}`, {
      method: "POST",
      body: {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "bulk_adjust_inventory",
          arguments: { updates: [{ name: "ביצים", delta: -2 }] },
        },
      },
    });
    assert.equal(queryKeyMcp.status, 200);
    assert.equal(
      (
        queryKeyMcp.json as {
          result: { structuredContent: { updatedCount: number; updated: Array<{ quantity: number }> } };
        }
      ).result.structuredContent.updated[0].quantity,
      10,
    );

    // Revoking token immediately blocks access
    await req(`/api/tokens/${tokId}`, { method: "DELETE", cookie: login.cookie });
    const afterRevoke = await req("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}` },
      body: { jsonrpc: "2.0", id: 4, method: "ping" },
    });
    assert.equal(afterRevoke.status, 401);

    // 2) Full OAuth 2.1 Dynamic Client Registration + PKCE S256 flow (ChatGPT / Claude)
    const reg = await req("/oauth/register", {
      method: "POST",
      body: {
        client_name: "ChatGPT",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      },
    });
    assert.equal(reg.status, 201);
    const clientId = (reg.json as { client_id: string }).client_id;

    const codeVerifier = "verifier_abcdefghijklmnopqrstuvwxyz_123456";
    const codeChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");

    const longState = "A".repeat(750) + "_end";
    const consentGet = await req(
      `/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent("https://chatgpt.com/connector_platform_oauth_redirect")}&response_type=code&code_challenge=${codeChallenge}&code_challenge_method=S256&state=${longState}`,
      { cookie: login.cookie },
    );
    assert.equal(consentGet.status, 200);
    assert.ok(consentGet.text.includes("ChatGPT"));

    const approvePost = await req("/oauth/authorize", {
      method: "POST",
      cookie: login.cookie,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      rawBody: new URLSearchParams({
        client_id: clientId,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        code_challenge: codeChallenge,
        state: longState,
        scope: "pantry:read pantry:write",
        decision: "approve",
      }).toString(),
    });
    assert.equal(approvePost.status, 302);
    const redirectLoc = new URL(approvePost.headers.get("location")!);
    assert.equal(redirectLoc.searchParams.get("state"), longState);
    const authCode = redirectLoc.searchParams.get("code")!;
    assert.ok(authCode);

    const tokenExchange = await req("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      rawBody: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        client_id: clientId,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        code_verifier: codeVerifier,
      }).toString(),
    });
    assert.equal(tokenExchange.status, 200);
    const accessToken = (tokenExchange.json as { access_token: string }).access_token;
    assert.ok(accessToken);

    // Use OAuth 2.1 access token against /mcp!
    const oauthMcp = await req("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}` },
      body: {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "get_shopping_list", arguments: {} },
      },
    });
    assert.equal(oauthMcp.status, 200);
    assert.equal(
      (oauthMcp.json as { result: { structuredContent: { count: number } } })
        .result.structuredContent.count,
      1,
    );

    // Connected OAuth app appears in /api/tokens and can be disconnected cleanly
    const connList = await req("/api/tokens", { cookie: login.cookie });
    assert.equal(connList.status, 200);
    const connected = (
      connList.json as { connectedApps: Array<{ clientId: string; clientName: string }> }
    ).connectedApps;
    assert.equal(connected.length, 1);
    assert.equal(connected[0].clientName, "ChatGPT");

    const disconnect = await req(`/api/mcp/connections/${clientId}`, {
      method: "DELETE",
      cookie: login.cookie,
    });
    assert.equal(disconnect.status, 200);

    const afterDisconnect = await req("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}` },
      body: { jsonrpc: "2.0", id: 11, method: "ping" },
    });
    assert.equal(afterDisconnect.status, 401);
  });

  it("normalizes Israeli supermarket receipts, filters junk, and batch-imports into pantry", async () => {
    delete process.env.GEMINI_API_KEY;
    const login = await req("/auth/dev-login", {
      method: "POST",
      body: { email: "receipts@example.com", name: "Receipt User" },
    });
    const me = await req("/api/me", { cookie: login.cookie });
    const hhId = (me.json as { household: { id: string } }).household.id;

    // Without GEMINI_API_KEY, /api/receipts/parse returns clean 503
    const unconfigured = await req("/api/receipts/parse", {
      method: "POST",
      cookie: login.cookie,
      body: { imageBase64: "A".repeat(200), mimeType: "image/jpeg" },
    });
    assert.equal(unconfigured.status, 503);
    assert.equal(
      (unconfigured.json as { error: string }).error,
      "receipt_ai_not_configured",
    );

    // Normalization filters bags/discounts, deduplicates, and matches official catalog barcodes
    const normalized = normalizeParsedReceipt(hhId, {
      storeName: "שופרסל",
      items: [
        { name: "חלב תנו 3%", barcode: "7290000000017", quantity: 2, location: "מקרר" },
        { name: "שקית נשיאה", quantity: 3, location: "אחר" },
        { name: "הנחת מועדון", quantity: 1, location: "אחר" },
        { name: "עגבניות שרי", quantity: 1, unit: "0.8 ק״ג", location: "מקרר" },
        { name: "עגבניות שרי", quantity: 1, location: "מקרר" },
      ],
    });
    assert.equal(normalized.storeName, "שופרסל");
    assert.equal(normalized.items.length, 2);
    assert.equal(normalized.items[0].name, "חלב תנובה 3%");
    assert.equal(normalized.items[0].matchedCatalog, true);
    assert.equal(normalized.items[0].quantity, 2);
    assert.equal(normalized.items[1].name, "עגבניות שרי");
    assert.equal(normalized.items[1].quantity, 2);

    // Batch import commits all items atomically
    const batch = await req("/api/inventory/batch", {
      method: "POST",
      cookie: login.cookie,
      body: { items: normalized.items },
    });
    assert.equal(batch.status, 200);
    assert.equal((batch.json as { importedCount: number }).importedCount, 2);

    const inv = await req("/api/inventory", { cookie: login.cookie });
    const items = (inv.json as { items: Array<{ name: string; quantity: number }> }).items;
    assert.equal(items.length, 2);
    assert.ok(items.some((i) => i.name === "חלב תנובה 3%" && i.quantity === 2));
    assert.ok(items.some((i) => i.name === "עגבניות שרי" && i.quantity === 2));
  });
});
