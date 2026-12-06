import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getDb } from "./db.ts";
import {
  checkRateLimit,
  getClientIp,
  getRequestOrigin,
  isSecureRequest,
  logEvent,
  parseCookies,
  readJsonBody,
  sendJson,
  serializeCookie,
  verifySameOrigin,
} from "./security.ts";

export const SESSION_COOKIE_NAME = "pantry_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_TRIAL_DAYS = 14;

export type UserRow = {
  id: string;
  google_sub: string;
  email: string;
  name: string;
  avatar_url: string | null;
  trial_ends_at: string;
  created_at: string;
  updated_at: string;
};

export type HouseholdRow = {
  id: string;
  name: string;
  owner_user_id: string;
  role: string;
};

export type SubscriptionRow = {
  user_id: string;
  provider: string;
  external_subscription_id: string | null;
  external_customer_id: string | null;
  variant_id: string | null;
  status: string;
  renews_at: string | null;
  ends_at: string | null;
  customer_portal_url: string | null;
  update_payment_url: string | null;
  updated_at: string;
};

export type EntitlementState = {
  hasAccess: boolean;
  status:
    | "free"
    | "active"
    | "trialing"
    | "cancelled_active"
    | "past_due"
    | "expired";
  trialDaysLeft: number;
  trialEndsAt: string;
  renewsAt: string | null;
  endsAt: string | null;
  canManageBilling: boolean;
};

export type AuthContext = {
  user: UserRow;
  household: HouseholdRow;
  subscription: SubscriptionRow | null;
  entitlement: EntitlementState;
  sessionTokenHash: string;
};

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value: string): string {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

export function isGoogleAuthConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

export function isBillingEnabled(): boolean {
  return process.env.BILLING_ENABLED === "1";
}

export function isDevAuthEnabled(): boolean {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  return process.env.ALLOW_DEV_LOGIN === "1" || !isGoogleAuthConfigured();
}

export function computeEntitlement(
  user: UserRow,
  subscription: SubscriptionRow | null,
  nowMs = Date.now(),
): EntitlementState {
  if (!isBillingEnabled()) {
    return {
      hasAccess: true,
      status: "free",
      trialDaysLeft: 0,
      trialEndsAt: user.trial_ends_at,
      renewsAt: null,
      endsAt: null,
      canManageBilling: false,
    };
  }

  const trialEndsMs = Date.parse(user.trial_ends_at);
  const trialRemainingMs = Number.isFinite(trialEndsMs)
    ? Math.max(0, trialEndsMs - nowMs)
    : 0;
  const trialDaysLeft = Math.ceil(trialRemainingMs / (24 * 60 * 60 * 1000));
  const canManageBilling = Boolean(
    subscription?.external_subscription_id || subscription?.customer_portal_url,
  );

  if (subscription) {
    const st = subscription.status.toLowerCase();
    if (st === "active" || st === "on_trial") {
      return {
        hasAccess: true,
        status: "active",
        trialDaysLeft,
        trialEndsAt: user.trial_ends_at,
        renewsAt: subscription.renews_at,
        endsAt: subscription.ends_at,
        canManageBilling,
      };
    }
    if (st === "past_due") {
      return {
        hasAccess: true,
        status: "past_due",
        trialDaysLeft,
        trialEndsAt: user.trial_ends_at,
        renewsAt: subscription.renews_at,
        endsAt: subscription.ends_at,
        canManageBilling,
      };
    }
    if (st === "cancelled" && subscription.ends_at) {
      const endsMs = Date.parse(subscription.ends_at);
      if (Number.isFinite(endsMs) && endsMs > nowMs) {
        return {
          hasAccess: true,
          status: "cancelled_active",
          trialDaysLeft,
          trialEndsAt: user.trial_ends_at,
          renewsAt: null,
          endsAt: subscription.ends_at,
          canManageBilling,
        };
      }
    }
  }

  if (trialRemainingMs > 0) {
    return {
      hasAccess: true,
      status: "trialing",
      trialDaysLeft,
      trialEndsAt: user.trial_ends_at,
      renewsAt: null,
      endsAt: null,
      canManageBilling,
    };
  }

  return {
    hasAccess: false,
    status: "expired",
    trialDaysLeft: 0,
    trialEndsAt: user.trial_ends_at,
    renewsAt: null,
    endsAt: subscription?.ends_at ?? null,
    canManageBilling,
  };
}

export async function upsertUserWithHousehold(params: {
  googleSub: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  trialDaysOverride?: number;
}): Promise<{ user: UserRow; household: HouseholdRow; isNew: boolean }> {
  const db = getDb();
  const now = new Date();
  const nowIso = now.toISOString();

  const existing = (await db
    .prepare("SELECT * FROM users WHERE google_sub = ? LIMIT 1")
    .get(params.googleSub)) as UserRow | undefined;

  let user: UserRow;
  let isNew = false;

  if (existing) {
    await db.prepare(
      `UPDATE users
       SET email = ?, name = ?, avatar_url = ?, updated_at = ?
       WHERE id = ?`,
    ).run(params.email, params.name, params.avatarUrl, nowIso, existing.id);
    user = {
      ...existing,
      email: params.email,
      name: params.name,
      avatar_url: params.avatarUrl,
      updated_at: nowIso,
    };
  } else {
    isNew = true;
    const trialDays =
      params.trialDaysOverride ??
      Math.max(0, Number(process.env.TRIAL_DAYS ?? DEFAULT_TRIAL_DAYS));
    const trialEndsAt = new Date(
      now.getTime() + trialDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    const userId = `usr_${crypto.randomBytes(12).toString("hex")}`;
    await db.prepare(
      `INSERT INTO users (id, google_sub, email, name, avatar_url, trial_ends_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      userId,
      params.googleSub,
      params.email,
      params.name,
      params.avatarUrl,
      trialEndsAt,
      nowIso,
      nowIso,
    );
    user = {
      id: userId,
      google_sub: params.googleSub,
      email: params.email,
      name: params.name,
      avatar_url: params.avatarUrl,
      trial_ends_at: trialEndsAt,
      created_at: nowIso,
      updated_at: nowIso,
    };
  }

  let household = (await db
    .prepare(
      `SELECT h.id, h.name, h.owner_user_id, hm.role
       FROM household_members hm
       JOIN households h ON h.id = hm.household_id
       WHERE hm.user_id = ?
       ORDER BY hm.joined_at ASC
       LIMIT 1`,
    )
    .get(user.id)) as HouseholdRow | undefined;

  if (!household) {
    const householdId = `hh_${crypto.randomBytes(12).toString("hex")}`;
    const firstName = user.name.trim().split(/\s+/)[0];
    const householdName = firstName ? `המזווה של ${firstName}` : "המזווה שלי";
    await db.prepare(
      `INSERT INTO households (id, name, owner_user_id, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(householdId, householdName, user.id, nowIso);
    await db.prepare(
      `INSERT INTO household_members (household_id, user_id, role, joined_at)
       VALUES (?, ?, 'owner', ?)`,
    ).run(householdId, user.id, nowIso);
    household = {
      id: householdId,
      name: householdName,
      owner_user_id: user.id,
      role: "owner",
    };
  }

  return { user, household, isNew };
}

export async function createSession(
  userId: string,
  userAgent: string | null,
): Promise<{ rawToken: string; expiresAt: string }> {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + SESSION_TTL_SECONDS * 1000,
  ).toISOString();

  await db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(tokenHash, userId, expiresAt, now.toISOString(), userAgent?.slice(0, 200) ?? null);

  // Opportunistic cleanup of expired sessions
  await db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now.toISOString());

  return { rawToken, expiresAt };
}

export function setSessionCookie(
  req: IncomingMessage,
  res: ServerResponse,
  rawToken: string,
): void {
  const secure =
    isSecureRequest(req) || process.env.NODE_ENV === "production";
  res.setHeader(
    "Set-Cookie",
    serializeCookie(SESSION_COOKIE_NAME, rawToken, {
      maxAge: SESSION_TTL_SECONDS,
      httpOnly: true,
      secure,
      sameSite: "Lax",
      path: "/",
    }),
  );
}

export function clearSessionCookie(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const secure =
    isSecureRequest(req) || process.env.NODE_ENV === "production";
  res.setHeader(
    "Set-Cookie",
    serializeCookie(SESSION_COOKIE_NAME, "", {
      maxAge: 0,
      httpOnly: true,
      secure,
      sameSite: "Lax",
      path: "/",
    }),
  );
}

export async function getAuthContext(req: IncomingMessage): Promise<AuthContext | null> {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) {
    return null;
  }

  const db = getDb();
  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  const session = (await db
    .prepare(
      `SELECT token_hash, user_id, expires_at
       FROM sessions
       WHERE token_hash = ?
       LIMIT 1`,
    )
    .get(tokenHash)) as
    | { token_hash: string; user_id: string; expires_at: string }
    | undefined;

  if (!session || session.expires_at <= nowIso) {
    if (session) {
      await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    }
    return null;
  }

  const user = (await db
    .prepare("SELECT * FROM users WHERE id = ? LIMIT 1")
    .get(session.user_id)) as UserRow | undefined;
  if (!user) {
    return null;
  }

  const household = (await db
    .prepare(
      `SELECT h.id, h.name, h.owner_user_id, hm.role
       FROM household_members hm
       JOIN households h ON h.id = hm.household_id
       WHERE hm.user_id = ?
       ORDER BY hm.joined_at ASC
       LIMIT 1`,
    )
    .get(user.id)) as HouseholdRow | undefined;
  if (!household) {
    return null;
  }

  const subscription =
    ((await db
      .prepare("SELECT * FROM subscriptions WHERE user_id = ? LIMIT 1")
      .get(user.id)) as SubscriptionRow | undefined) ?? null;

  return {
    user,
    household,
    subscription,
    entitlement: computeEntitlement(user, subscription),
    sessionTokenHash: tokenHash,
  };
}

function redirect(res: ServerResponse, location: string): void {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

export async function handleAuthRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const urlStr = req.url ?? "";
  if (!urlStr.startsWith("/auth/")) {
    return false;
  }

  const url = new URL(urlStr, "http://localhost");
  const pathname = url.pathname;
  const ip = getClientIp(req);

  const rl = checkRateLimit(`auth:${ip}`, 30, 5 * 60 * 1000);
  if (!rl.allowed) {
    sendJson(
      res,
      429,
      { error: "rate_limited" },
      { "Retry-After": String(rl.retryAfterSec) },
    );
    return true;
  }

  if (req.method === "GET" && pathname === "/auth/google") {
    if (!isGoogleAuthConfigured()) {
      redirect(res, "/?auth_error=google_not_configured");
      return true;
    }

    const clientId = process.env.GOOGLE_CLIENT_ID!.trim();
    const redirectUri = `${getRequestOrigin(req)}/auth/google/callback`;
    const state = crypto.randomBytes(24).toString("hex");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = sha256Base64Url(codeVerifier);
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();

    const rawRedirectTo = url.searchParams.get("redirect_to") ?? "/";
    const redirectTo =
      rawRedirectTo.startsWith("/") && !rawRedirectTo.startsWith("//")
        ? rawRedirectTo.slice(0, 8192)
        : "/";

    const db = getDb();
    await db.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").run(
      new Date().toISOString(),
    );
    await db.prepare(
      `INSERT INTO oauth_states (state, code_verifier, redirect_to, expires_at)
       VALUES (?, ?, ?, ?)`,
    ).run(state, codeVerifier, redirectTo, expiresAt);

    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("prompt", "select_account");

    redirect(res, authUrl.toString());
    return true;
  }

  if (req.method === "GET" && pathname === "/auth/google/callback") {
    if (!isGoogleAuthConfigured()) {
      redirect(res, "/?auth_error=google_not_configured");
      return true;
    }

    const oauthError = url.searchParams.get("error");
    if (oauthError) {
      redirect(res, `/?auth_error=${encodeURIComponent(oauthError)}`);
      return true;
    }

    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();
    if (!code || !state) {
      redirect(res, "/?auth_error=missing_code");
      return true;
    }

    const db = getDb();
    const stored = (await db
      .prepare(
        "SELECT state, code_verifier, redirect_to, expires_at FROM oauth_states WHERE state = ? LIMIT 1",
      )
      .get(state)) as
      | {
          state: string;
          code_verifier: string;
          redirect_to: string;
          expires_at: string;
        }
      | undefined;

    if (stored) {
      await db.prepare("DELETE FROM oauth_states WHERE state = ?").run(state);
    }

    if (!stored || stored.expires_at <= new Date().toISOString()) {
      redirect(res, "/?auth_error=invalid_state");
      return true;
    }

    try {
      const redirectUri = `${getRequestOrigin(req)}/auth/google/callback`;
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
          client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
          code_verifier: stored.code_verifier,
        }),
      });

      if (!tokenRes.ok) {
        logEvent("error", "google_token_exchange_failed", {
          status: tokenRes.status,
        });
        redirect(res, "/?auth_error=token_exchange_failed");
        return true;
      }

      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        redirect(res, "/?auth_error=missing_access_token");
        return true;
      }

      const profileRes = await fetch(
        "https://openidconnect.googleapis.com/v1/userinfo",
        {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        },
      );
      if (!profileRes.ok) {
        logEvent("error", "google_userinfo_failed", {
          status: profileRes.status,
        });
        redirect(res, "/?auth_error=profile_fetch_failed");
        return true;
      }

      const profile = (await profileRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };

      if (!profile.sub || !profile.email || profile.email_verified === false) {
        redirect(res, "/?auth_error=unverified_email");
        return true;
      }

      const { user, isNew } = await upsertUserWithHousehold({
        googleSub: profile.sub,
        email: profile.email.trim().toLowerCase(),
        name: (profile.name || profile.email.split("@")[0] || "משתמש").trim(),
        avatarUrl: profile.picture?.trim() || null,
      });

      const session = await createSession(
        user.id,
        typeof req.headers["user-agent"] === "string"
          ? req.headers["user-agent"]
          : null,
      );
      setSessionCookie(req, res, session.rawToken);
      logEvent("info", "google_login_success", { userId: user.id, isNew });

      const safeRedirect = stored.redirect_to.startsWith("/")
        ? stored.redirect_to
        : "/";
      redirect(res, safeRedirect);
      return true;
    } catch (err) {
      logEvent("error", "google_oauth_callback_exception", {
        message: err instanceof Error ? err.message : String(err),
      });
      redirect(res, "/?auth_error=oauth_failed");
      return true;
    }
  }

  if (req.method === "POST" && pathname === "/auth/logout") {
    if (!verifySameOrigin(req)) {
      sendJson(res, 403, { error: "csrf_rejected" });
      return true;
    }
    const auth = await getAuthContext(req);
    if (auth) {
      const db = getDb();
      await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(
        auth.sessionTokenHash,
      );
    }
    clearSessionCookie(req, res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === "POST" && pathname === "/auth/dev-login") {
    if (!isDevAuthEnabled()) {
      sendJson(res, 404, { error: "not_found" });
      return true;
    }
    if (!verifySameOrigin(req)) {
      sendJson(res, 403, { error: "csrf_rejected" });
      return true;
    }
    const body = await readJsonBody(req);
    const email =
      typeof body.email === "string" && body.email.trim()
        ? body.email.trim().toLowerCase()
        : "demo@pantry.local";
    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : "משתמש הדגמה";
    const expiredTrial = Boolean(body.expiredTrial);

    const { user } = await upsertUserWithHousehold({
      googleSub: `dev:${email}`,
      email,
      name,
      avatarUrl: null,
      trialDaysOverride: expiredTrial ? 0 : DEFAULT_TRIAL_DAYS,
    });
    if (expiredTrial) {
      const pastIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      await getDb()
        .prepare("UPDATE users SET trial_ends_at = ? WHERE id = ?")
        .run(pastIso, user.id);
    }

    const session = await createSession(user.id, "dev-login");
    setSessionCookie(req, res, session.rawToken);
    sendJson(res, 200, { ok: true, userId: user.id });
    return true;
  }

  sendJson(res, 404, { error: "unknown_auth_endpoint" });
  return true;
}
