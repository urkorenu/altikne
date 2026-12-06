import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  computeEntitlement,
  getAuthContext,
  isGoogleAuthConfigured,
  type AuthContext,
  type HouseholdRow,
  type SubscriptionRow,
  type UserRow,
} from "./auth.ts";
import { getDb } from "./db.ts";
import {
  HttpError,
  applySecurityHeaders,
  checkRateLimit,
  clampString,
  getClientIp,
  getRequestOrigin,
  logEvent,
  readJsonBody,
  readRawBody,
  sendJson,
  verifySameOrigin,
} from "./security.ts";

const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ACCESS_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value: string): string {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function applyMcpCors(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Mcp-Session-Id, WWW-Authenticate",
  );
}

/* ---------- Personal API Tokens (Gemini CLI, Antigravity, Cursor, scripts) ---------- */

export type ApiTokenInfo = {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  createdAt: string;
};

export async function listUserApiTokens(userId: string): Promise<ApiTokenInfo[]> {
  return (await getDb()
    .prepare(
      `SELECT id, name, prefix, last_used_at AS "lastUsedAt", created_at AS "createdAt"
       FROM api_tokens
       WHERE user_id = ?
       ORDER BY created_at DESC`,
    )
    .all(userId)) as ApiTokenInfo[];
}

export async function createUserApiToken(
  auth: AuthContext,
  name: string,
): Promise<{ token: string; info: ApiTokenInfo }> {
  const db = getDb();
  const existingCount = (
    (await db
      .prepare("SELECT COUNT(*) AS count FROM api_tokens WHERE user_id = ?")
      .get(auth.user.id)) as { count: number }
  ).count;

  if (existingCount >= 10) {
    throw new HttpError(400, "max_tokens_reached");
  }

  const id = `tok_${crypto.randomBytes(8).toString("hex")}`;
  const rawToken = `altikne_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = sha256Hex(rawToken);
  const prefix = rawToken.slice(0, 14);
  const nowIso = new Date().toISOString();

  await db.prepare(
    `INSERT INTO api_tokens (id, token_hash, prefix, name, user_id, household_id, last_used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(id, tokenHash, prefix, name, auth.user.id, auth.household.id, nowIso);

  logEvent("info", "api_token_created", { userId: auth.user.id, tokenId: id });
  return {
    token: rawToken,
    info: { id, name, prefix, lastUsedAt: null, createdAt: nowIso },
  };
}

export async function revokeUserApiToken(userId: string, tokenId: string): Promise<void> {
  await getDb()
    .prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?")
    .run(tokenId, userId);
}

export type ConnectedOAuthApp = {
  clientId: string;
  clientName: string;
  connectedAt: string;
  expiresAt: string;
};

export async function listConnectedOAuthApps(userId: string): Promise<ConnectedOAuthApp[]> {
  const nowIso = new Date().toISOString();
  return (await getDb()
    .prepare(
      `SELECT
         t.client_id AS "clientId",
         COALESCE(c.client_name, t.client_id) AS "clientName",
         MIN(t.created_at) AS "connectedAt",
         MAX(t.expires_at) AS "expiresAt"
       FROM oauth_access_tokens t
       LEFT JOIN oauth_clients c ON c.client_id = t.client_id
       WHERE t.user_id = ? AND t.expires_at > ?
       GROUP BY t.client_id, c.client_name
       ORDER BY MAX(t.created_at) DESC`,
    )
    .all(userId, nowIso)) as ConnectedOAuthApp[];
}

export async function revokeConnectedOAuthApp(userId: string, clientId: string): Promise<void> {
  await getDb()
    .prepare(
      "DELETE FROM oauth_access_tokens WHERE user_id = ? AND client_id = ?",
    )
    .run(userId, clientId);
  logEvent("info", "mcp_oauth_client_revoked", { userId, clientId });
}

/* ---------- Bearer Token Resolution for /mcp ---------- */

export type McpAuthContext = {
  user: UserRow;
  household: HouseholdRow;
  hasAccess: boolean;
  authType: "api_token" | "oauth";
};

async function hydrateUserContext(
  userId: string,
  preferredHouseholdId: string,
  authType: "api_token" | "oauth",
): Promise<McpAuthContext | null> {
  const db = getDb();
  const user = (await db
    .prepare("SELECT * FROM users WHERE id = ? LIMIT 1")
    .get(userId)) as UserRow | undefined;
  if (!user) {
    return null;
  }

  const household =
    ((await db
      .prepare(
        `SELECT h.id, h.name, h.owner_user_id, hm.role
         FROM household_members hm
         JOIN households h ON h.id = hm.household_id
         WHERE hm.user_id = ? AND h.id = ?
         LIMIT 1`,
      )
      .get(user.id, preferredHouseholdId)) as HouseholdRow | undefined) ??
    ((await db
      .prepare(
        `SELECT h.id, h.name, h.owner_user_id, hm.role
         FROM household_members hm
         JOIN households h ON h.id = hm.household_id
         WHERE hm.user_id = ?
         ORDER BY hm.joined_at ASC
         LIMIT 1`,
      )
      .get(user.id)) as HouseholdRow | undefined);

  if (!household) {
    return null;
  }

  const sub =
    ((await db
      .prepare("SELECT * FROM subscriptions WHERE user_id = ? LIMIT 1")
      .get(user.id)) as SubscriptionRow | undefined) ?? null;

  const entitlement = computeEntitlement(user, sub);
  return {
    user,
    household,
    hasAccess: entitlement.hasAccess,
    authType,
  };
}

export async function resolveMcpBearerAuth(req: IncomingMessage): Promise<McpAuthContext | null> {
  let rawToken = "";
  const header = req.headers.authorization;
  if (header && header.toLowerCase().startsWith("bearer ")) {
    rawToken = header.slice(7).trim();
  } else if (req.url) {
    // Optional single-URL secret key support (?key=altikne_...) for MCP clients without custom headers
    const url = new URL(req.url, "http://localhost");
    const queryKey = (
      url.searchParams.get("key") ||
      url.searchParams.get("token") ||
      ""
    ).trim();
    if (queryKey.startsWith("altikne_")) {
      rawToken = queryKey;
    }
  }
  if (!rawToken) {
    return null;
  }

  const db = getDb();
  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  // 1. Personal API token
  const apiRow = (await db
    .prepare(
      "SELECT id, user_id, household_id FROM api_tokens WHERE token_hash = ? LIMIT 1",
    )
    .get(tokenHash)) as
    | { id: string; user_id: string; household_id: string }
    | undefined;

  if (apiRow) {
    await db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(
      nowIso,
      apiRow.id,
    );
    return hydrateUserContext(apiRow.user_id, apiRow.household_id, "api_token");
  }

  // 2. OAuth 2.1 access token
  const oauthRow = (await db
    .prepare(
      "SELECT user_id, household_id, expires_at FROM oauth_access_tokens WHERE token_hash = ? LIMIT 1",
    )
    .get(tokenHash)) as
    | { user_id: string; household_id: string; expires_at: string }
    | undefined;

  if (oauthRow) {
    if (oauthRow.expires_at <= nowIso) {
      return null;
    }
    return hydrateUserContext(oauthRow.user_id, oauthRow.household_id, "oauth");
  }

  return null;
}

/* ---------- MCP OAuth 2.1 + PKCE + Dynamic Client Registration ---------- */

function isValidRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === "https:") {
      return true;
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function readFormOrJson(
  req: IncomingMessage,
): Promise<Record<string, string>> {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (contentType.includes("application/json")) {
    const obj = await readJsonBody(req);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined && v !== null) {
        out[k] = String(v);
      }
    }
    return out;
  }
  const raw = (await readRawBody(req, 32 * 1024)).toString("utf8");
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

function renderConsentHtml(params: {
  clientName: string;
  userName: string;
  userEmail: string;
  householdName: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scope: string;
}): string {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>אישור חיבור — אל תקנה</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f6f4ef; color: #1c1917; min-height: 100dvh; display: grid; place-items: center; padding: 1.25rem; }
    .card { width: 100%; max-width: 24rem; background: #fff; border: 1px solid rgba(28,25,23,0.08); border-radius: 22px; padding: 1.5rem; box-shadow: 0 8px 28px rgba(28,25,23,0.08); }
    h1 { margin: 0 0 0.5rem; font-size: 1.35rem; }
    p { margin: 0.35rem 0; color: #57534e; font-size: 0.94rem; line-height: 1.5; }
    .box { margin: 1rem 0; padding: 0.85rem 1rem; background: #f6f4ef; border-radius: 14px; font-size: 0.88rem; }
    ul { margin: 0.5rem 0 0; padding-inline-start: 1.2rem; color: #44403c; }
    li { margin-bottom: 0.3rem; }
    .actions { display: flex; flex-direction: column; gap: 0.55rem; margin-top: 1.2rem; }
    button { border: 0; border-radius: 999px; padding: 0.78rem 1.2rem; font: inherit; font-weight: 600; cursor: pointer; }
    .approve { background: #2d5a3d; color: #fff; }
    .cancel { background: #efece5; color: #57534e; }
  </style>
</head>
<body>
  <div class="card">
    <div style="display:flex;align-items:center;gap:0.65rem;margin-bottom:0.75rem;">
      <img src="/icon-192.png" alt="אל תקנה" width="38" height="38" style="border-radius:10px;" />
      <div>
        <div style="font-size:0.78rem;color:#2d5a3d;font-weight:700;">אל תקנה · altikne.com</div>
        <h1 style="margin:0;">חיבור ל-${escapeHtml(params.clientName)}</h1>
      </div>
    </div>
    <p><strong>${escapeHtml(params.clientName)}</strong> מבקש גישה למזווה שלך (<strong>${escapeHtml(params.householdName)}</strong>) כדי להציע מתכונים ולבדוק מלאי.</p>
    <div class="box">
      <div>מחובר בתור: <strong>${escapeHtml(params.userName)}</strong> (${escapeHtml(params.userEmail)})</div>
      <ul>
        <li>קריאת המלאי במזווה, במקרר ובמקפיא</li>
        <li>בדיקת מוצרים שעומדים לפוג ורשימת קניות</li>
        <li>עדכון כמויות והוספת פריטים לרשימת הקניות</li>
      </ul>
    </div>
    <form method="POST" action="/oauth/authorize" class="actions">
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <input type="hidden" name="scope" value="${escapeHtml(params.scope)}" />
      <button type="submit" name="decision" value="approve" class="approve">אשר חיבור</button>
      <button type="submit" name="decision" value="deny" class="cancel">ביטול</button>
    </form>
  </div>
</body>
</html>`;
}

export async function handleMcpOAuthRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const urlStr = req.url ?? "";
  if (
    !urlStr.startsWith("/.well-known/oauth-") &&
    !urlStr.startsWith("/oauth/")
  ) {
    return false;
  }

  applySecurityHeaders(req, res);
  applyMcpCors(res);

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }

  const url = new URL(urlStr, "http://localhost");
  const pathname = url.pathname;
  const origin = getRequestOrigin(req);

  // RFC 9728 Protected Resource Metadata
  if (
    req.method === "GET" &&
    (pathname === "/.well-known/oauth-protected-resource" ||
      pathname === "/.well-known/oauth-protected-resource/mcp")
  ) {
    sendJson(res, 200, {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ["pantry:read", "pantry:write"],
      bearer_methods_supported: ["header"],
    });
    return true;
  }

  // RFC 8414 Authorization Server Metadata
  if (
    req.method === "GET" &&
    pathname === "/.well-known/oauth-authorization-server"
  ) {
    sendJson(res, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["pantry:read", "pantry:write"],
    });
    return true;
  }

  const ip = getClientIp(req);
  const rl = checkRateLimit(`oauth:${ip}`, 40, 5 * 60_000);
  if (!rl.allowed) {
    sendJson(
      res,
      429,
      { error: "rate_limited" },
      { "Retry-After": String(rl.retryAfterSec) },
    );
    return true;
  }

  // RFC 7591 Dynamic Client Registration (used by ChatGPT & Claude MCP Connectors)
  if (req.method === "POST" && pathname === "/oauth/register") {
    try {
      const body = await readJsonBody(req, 16 * 1024);
      const clientName = clampString(body.client_name, 80) ?? "AI Assistant";
      const rawUris = Array.isArray(body.redirect_uris)
        ? body.redirect_uris.map(String)
        : [];
      const redirectUris = rawUris.filter(isValidRedirectUri).slice(0, 10);
      if (redirectUris.length === 0) {
        sendJson(res, 400, {
          error: "invalid_redirect_uri",
          error_description: "At least one valid https or localhost redirect_uri is required",
        });
        return true;
      }

      const clientId = `mcp_${crypto.randomBytes(12).toString("hex")}`;
      await getDb()
        .prepare(
          `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(
          clientId,
          clientName,
          JSON.stringify(redirectUris),
          new Date().toISOString(),
        );

      logEvent("info", "mcp_oauth_client_registered", { clientId, clientName });
      sendJson(res, 201, {
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
      return true;
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.code });
        return true;
      }
      sendJson(res, 400, { error: "invalid_client_metadata" });
      return true;
    }
  }

  // OAuth 2.1 Authorization Endpoint (GET shows consent; POST issues PKCE code)
  if (pathname === "/oauth/authorize" && req.method === "GET") {
    const clientId = url.searchParams.get("client_id")?.trim() ?? "";
    const redirectUri = url.searchParams.get("redirect_uri")?.trim() ?? "";
    const responseType = url.searchParams.get("response_type")?.trim() ?? "";
    const codeChallenge = url.searchParams.get("code_challenge")?.trim() ?? "";
    const codeChallengeMethod =
      url.searchParams.get("code_challenge_method")?.trim() ?? "S256";
    const state = url.searchParams.get("state")?.trim() ?? "";
    const scope =
      url.searchParams.get("scope")?.trim() || "pantry:read pantry:write";

    const client = (await getDb()
      .prepare(
        "SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ? LIMIT 1",
      )
      .get(clientId)) as
      | { client_id: string; client_name: string; redirect_uris: string }
      | undefined;

    if (!client) {
      sendJson(res, 400, { error: "invalid_client" });
      return true;
    }

    const allowedUris = JSON.parse(client.redirect_uris) as string[];
    if (!allowedUris.includes(redirectUri)) {
      sendJson(res, 400, { error: "invalid_redirect_uri" });
      return true;
    }
    if (responseType !== "code" || !codeChallenge || codeChallengeMethod !== "S256") {
      sendJson(res, 400, { error: "invalid_request" });
      return true;
    }

    const auth = await getAuthContext(req);
    if (!auth) {
      const target = isGoogleAuthConfigured()
        ? `/auth/google?redirect_to=${encodeURIComponent(urlStr)}`
        : `/?redirect_to=${encodeURIComponent(urlStr)}`;
      res.statusCode = 302;
      res.setHeader("Location", target);
      res.end();
      return true;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(
      renderConsentHtml({
        clientName: client.client_name,
        userName: auth.user.name,
        userEmail: auth.user.email,
        householdName: auth.household.name,
        clientId,
        redirectUri,
        codeChallenge,
        state,
        scope,
      }),
    );
    return true;
  }

  if (pathname === "/oauth/authorize" && req.method === "POST") {
    if (!verifySameOrigin(req)) {
      sendJson(res, 403, { error: "csrf_rejected" });
      return true;
    }
    const auth = await getAuthContext(req);
    if (!auth) {
      sendJson(res, 401, { error: "unauthorized" });
      return true;
    }

    const form = await readFormOrJson(req);
    const clientId = (form.client_id ?? "").trim();
    const redirectUri = (form.redirect_uri ?? "").trim();
    const codeChallenge = (form.code_challenge ?? "").trim();
    const state = (form.state ?? "").trim();
    const scope = (form.scope ?? "").trim() || "pantry:read pantry:write";
    const decision = (form.decision ?? "").trim();

    const client = (await getDb()
      .prepare(
        "SELECT client_id, redirect_uris FROM oauth_clients WHERE client_id = ? LIMIT 1",
      )
      .get(clientId)) as { client_id: string; redirect_uris: string } | undefined;

    if (!client) {
      sendJson(res, 400, { error: "invalid_client" });
      return true;
    }
    const allowedUris = JSON.parse(client.redirect_uris) as string[];
    if (!allowedUris.includes(redirectUri)) {
      sendJson(res, 400, { error: "invalid_redirect_uri" });
      return true;
    }

    const callbackUrl = new URL(redirectUri);
    if (state) {
      callbackUrl.searchParams.set("state", state);
    }

    if (decision !== "approve") {
      callbackUrl.searchParams.set("error", "access_denied");
      res.statusCode = 302;
      res.setHeader("Location", callbackUrl.toString());
      res.end();
      return true;
    }

    const rawCode = crypto.randomBytes(24).toString("base64url");
    const codeHash = sha256Hex(rawCode);
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString();

    const db = getDb();
    await db.prepare("DELETE FROM oauth_auth_codes WHERE expires_at <= ?").run(
      new Date().toISOString(),
    );
    await db.prepare(
      `INSERT INTO oauth_auth_codes (code_hash, client_id, user_id, household_id, redirect_uri, code_challenge, scope, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      codeHash,
      clientId,
      auth.user.id,
      auth.household.id,
      redirectUri,
      codeChallenge,
      scope,
      expiresAt,
    );

    callbackUrl.searchParams.set("code", rawCode);
    res.statusCode = 302;
    res.setHeader("Location", callbackUrl.toString());
    res.end();
    return true;
  }

  // OAuth 2.1 Token Endpoint
  if (pathname === "/oauth/token" && req.method === "POST") {
    const form = await readFormOrJson(req);
    const grantType = (form.grant_type ?? "").trim();
    const db = getDb();
    const now = new Date();
    const nowIso = now.toISOString();

    if (grantType === "authorization_code") {
      const code = (form.code ?? "").trim();
      const redirectUri = (form.redirect_uri ?? "").trim();
      let clientId = (form.client_id ?? "").trim();
      if (!clientId) {
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.toLowerCase().startsWith("basic ")) {
          const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
          const colon = decoded.indexOf(":");
          clientId = (colon >= 0 ? decoded.slice(0, colon) : decoded).trim();
        }
      }
      const codeVerifier = (form.code_verifier ?? "").trim();

      if (!code || !redirectUri || !codeVerifier) {
        sendJson(res, 400, { error: "invalid_request" });
        return true;
      }

      const codeHash = sha256Hex(code);
      const stored = (await db
        .prepare("SELECT * FROM oauth_auth_codes WHERE code_hash = ? LIMIT 1")
        .get(codeHash)) as
        | {
            code_hash: string;
            client_id: string;
            user_id: string;
            household_id: string;
            redirect_uri: string;
            code_challenge: string;
            scope: string;
            expires_at: string;
          }
        | undefined;

      if (stored) {
        await db.prepare("DELETE FROM oauth_auth_codes WHERE code_hash = ?").run(
          codeHash,
        );
      }

      if (
        !stored ||
        stored.expires_at <= nowIso ||
        stored.redirect_uri !== redirectUri ||
        (clientId && stored.client_id !== clientId) ||
        sha256Base64Url(codeVerifier) !== stored.code_challenge
      ) {
        sendJson(res, 400, { error: "invalid_grant" });
        return true;
      }

      const accessToken = crypto.randomBytes(32).toString("base64url");
      const refreshToken = crypto.randomBytes(32).toString("base64url");
      const expiresAt = new Date(
        now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000,
      ).toISOString();

      await db.prepare(
        `INSERT INTO oauth_access_tokens (token_hash, refresh_token_hash, client_id, user_id, household_id, scope, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        sha256Hex(accessToken),
        sha256Hex(refreshToken),
        stored.client_id,
        stored.user_id,
        stored.household_id,
        stored.scope,
        expiresAt,
        nowIso,
      );

      sendJson(res, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: stored.scope,
      });
      return true;
    }

    if (grantType === "refresh_token") {
      const refreshToken = (form.refresh_token ?? "").trim();
      if (!refreshToken) {
        sendJson(res, 400, { error: "invalid_request" });
        return true;
      }
      const existing = (await db
        .prepare(
          "SELECT * FROM oauth_access_tokens WHERE refresh_token_hash = ? LIMIT 1",
        )
        .get(sha256Hex(refreshToken))) as
        | {
            token_hash: string;
            client_id: string;
            user_id: string;
            household_id: string;
            scope: string;
          }
        | undefined;

      if (!existing) {
        sendJson(res, 400, { error: "invalid_grant" });
        return true;
      }

      const newAccess = crypto.randomBytes(32).toString("base64url");
      const newRefresh = crypto.randomBytes(32).toString("base64url");
      const expiresAt = new Date(
        now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000,
      ).toISOString();

      await db.prepare("DELETE FROM oauth_access_tokens WHERE token_hash = ?").run(
        existing.token_hash,
      );
      await db.prepare(
        `INSERT INTO oauth_access_tokens (token_hash, refresh_token_hash, client_id, user_id, household_id, scope, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        sha256Hex(newAccess),
        sha256Hex(newRefresh),
        existing.client_id,
        existing.user_id,
        existing.household_id,
        existing.scope,
        expiresAt,
        nowIso,
      );

      sendJson(res, 200, {
        access_token: newAccess,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: newRefresh,
        scope: existing.scope,
      });
      return true;
    }

    sendJson(res, 400, { error: "unsupported_grant_type" });
    return true;
  }

  sendJson(res, 404, { error: "not_found" });
  return true;
}
