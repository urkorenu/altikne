import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthContext } from "./auth.ts";
import { getDb } from "./db.ts";
import {
  HttpError,
  getRequestOrigin,
  logEvent,
  readRawBody,
  sendJson,
} from "./security.ts";

const LS_API_BASE = "https://api.lemonsqueezy.com/v1";

export function isBillingConfigured(): boolean {
  return Boolean(
    process.env.LEMONSQUEEZY_API_KEY?.trim() &&
      process.env.LEMONSQUEEZY_STORE_ID?.trim() &&
      process.env.LEMONSQUEEZY_VARIANT_ID?.trim(),
  );
}

export function hasYearlyPlan(): boolean {
  return Boolean(
    isBillingConfigured() && process.env.LEMONSQUEEZY_YEARLY_VARIANT_ID?.trim(),
  );
}

export function verifyLemonSqueezySignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) {
    return false;
  }
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export async function createCheckoutUrl(
  auth: AuthContext,
  req: IncomingMessage,
  plan: "monthly" | "yearly" = "monthly",
): Promise<string> {
  if (!isBillingConfigured()) {
    throw new HttpError(
      503,
      "billing_not_configured",
      "Lemon Squeezy billing is not configured on this server",
    );
  }

  const apiKey = process.env.LEMONSQUEEZY_API_KEY!.trim();
  const storeId = process.env.LEMONSQUEEZY_STORE_ID!.trim();
  const variantId =
    plan === "yearly" && process.env.LEMONSQUEEZY_YEARLY_VARIANT_ID?.trim()
      ? process.env.LEMONSQUEEZY_YEARLY_VARIANT_ID.trim()
      : process.env.LEMONSQUEEZY_VARIANT_ID!.trim();

  const origin = getRequestOrigin(req);

  const payload = {
    data: {
      type: "checkouts",
      attributes: {
        product_options: {
          redirect_url: `${origin}/?billing=success`,
          receipt_button_text: "חזרה לאל תקנה",
          receipt_link_url: `${origin}/`,
          enabled_variants: [Number(variantId)],
        },
        checkout_options: {
          embed: false,
          media: false,
          logo: true,
        },
        checkout_data: {
          email: auth.user.email,
          name: auth.user.name,
          custom: {
            user_id: auth.user.id,
            household_id: auth.household.id,
          },
        },
      },
      relationships: {
        store: {
          data: { type: "stores", id: storeId },
        },
        variant: {
          data: { type: "variants", id: variantId },
        },
      },
    },
  };

  const res = await fetch(`${LS_API_BASE}/checkouts`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.api+json",
      "Content-Type": "application/vnd.api+json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    logEvent("error", "lemonsqueezy_checkout_failed", {
      status: res.status,
      body: errText.slice(0, 300),
      userId: auth.user.id,
    });
    throw new HttpError(502, "checkout_creation_failed");
  }

  const data = (await res.json()) as {
    data?: { attributes?: { url?: string } };
  };
  const url = data.data?.attributes?.url;
  if (!url) {
    throw new HttpError(502, "checkout_url_missing");
  }

  logEvent("info", "lemonsqueezy_checkout_created", {
    userId: auth.user.id,
    plan,
  });
  return url;
}

export async function getCustomerPortalUrl(auth: AuthContext): Promise<string> {
  const sub = auth.subscription;
  if (!sub) {
    throw new HttpError(404, "no_subscription");
  }

  const apiKey = process.env.LEMONSQUEEZY_API_KEY?.trim();
  if (apiKey && sub.external_subscription_id) {
    try {
      const res = await fetch(
        `${LS_API_BASE}/subscriptions/${encodeURIComponent(sub.external_subscription_id)}`,
        {
          headers: {
            Accept: "application/vnd.api+json",
            Authorization: `Bearer ${apiKey}`,
          },
        },
      );
      if (res.ok) {
        const data = (await res.json()) as {
          data?: {
            attributes?: {
              urls?: {
                customer_portal?: string;
                update_payment_method?: string;
              };
            };
          };
        };
        const portal = data.data?.attributes?.urls?.customer_portal ?? null;
        const updatePayment =
          data.data?.attributes?.urls?.update_payment_method ?? null;
        if (portal) {
          await getDb()
            .prepare(
              `UPDATE subscriptions
               SET customer_portal_url = ?, update_payment_url = COALESCE(?, update_payment_url), updated_at = ?
               WHERE user_id = ?`,
            )
            .run(portal, updatePayment, new Date().toISOString(), auth.user.id);
          return portal;
        }
      }
    } catch (err) {
      logEvent("warn", "lemonsqueezy_portal_refresh_failed", {
        userId: auth.user.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (sub.customer_portal_url) {
    return sub.customer_portal_url;
  }
  throw new HttpError(404, "portal_unavailable");
}

const SUBSCRIPTION_EVENTS = new Set([
  "subscription_created",
  "subscription_updated",
  "subscription_cancelled",
  "subscription_resumed",
  "subscription_expired",
  "subscription_paused",
  "subscription_unpaused",
  "subscription_payment_failed",
  "subscription_payment_recovered",
  "subscription_payment_success",
]);

type LemonSqueezyWebhookPayload = {
  meta?: {
    event_name?: string;
    custom_data?: {
      user_id?: string;
    };
  };
  data?: {
    id?: string | number;
    attributes?: {
      customer_id?: string | number;
      variant_id?: string | number;
      user_email?: string;
      status?: string;
      renews_at?: string | null;
      ends_at?: string | null;
      updated_at?: string;
      created_at?: string;
      urls?: {
        customer_portal?: string | null;
        update_payment_method?: string | null;
      };
    };
  };
};

export async function handleLemonSqueezyWebhook(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const secret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET?.trim();
  if (!secret) {
    sendJson(res, 503, { error: "webhook_not_configured" });
    return;
  }

  const rawBody = await readRawBody(req, 256 * 1024);
  const sigHeader = req.headers["x-signature"];
  const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;

  if (!verifyLemonSqueezySignature(rawBody, signature, secret)) {
    logEvent("warn", "lemonsqueezy_webhook_invalid_signature");
    sendJson(res, 401, { error: "invalid_signature" });
    return;
  }

  let payload: LemonSqueezyWebhookPayload;
  try {
    payload = JSON.parse(rawBody.toString("utf8")) as LemonSqueezyWebhookPayload;
  } catch {
    sendJson(res, 400, { error: "invalid_json" });
    return;
  }

  const eventName = payload.meta?.event_name ?? "";
  const externalSubId = payload.data?.id ? String(payload.data.id) : null;
  const attrs = payload.data?.attributes ?? {};

  const bodyHash = crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 16);
  const eventKey = `${eventName}:${externalSubId ?? "none"}:${attrs.updated_at ?? attrs.created_at ?? bodyHash}`;

  const db = getDb();
  const inserted = (await db
    .prepare(
      `INSERT INTO webhook_events (id, provider, event_name, received_at)
       VALUES (?, 'lemonsqueezy', ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(eventKey, eventName, new Date().toISOString()));

  if (inserted.changes === 0) {
    sendJson(res, 200, { ok: true, duplicate: true });
    return;
  }

  if (!SUBSCRIPTION_EVENTS.has(eventName)) {
    sendJson(res, 200, { ok: true, ignored: true });
    return;
  }

  // Resolve user_id via custom_data -> existing external_subscription_id -> email
  let userId = payload.meta?.custom_data?.user_id?.trim() || null;

  if (userId) {
    const exists = (await db
      .prepare("SELECT id FROM users WHERE id = ? LIMIT 1")
      .get(userId)) as { id: string } | undefined;
    if (!exists) {
      userId = null;
    }
  }

  if (!userId && externalSubId) {
    const bySub = (await db
      .prepare(
        "SELECT user_id FROM subscriptions WHERE external_subscription_id = ? LIMIT 1",
      )
      .get(externalSubId)) as { user_id: string } | undefined;
    userId = bySub?.user_id ?? null;
  }

  if (!userId && attrs.user_email) {
    const byEmail = (await db
      .prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1")
      .get(attrs.user_email.trim())) as { id: string } | undefined;
    userId = byEmail?.id ?? null;
  }

  if (!userId) {
    logEvent("warn", "lemonsqueezy_webhook_user_not_found", {
      eventName,
      externalSubId,
    });
    sendJson(res, 200, { ok: true, matched: false });
    return;
  }

  // Map payment_failed / payment_recovered cleanly if status wasn't explicit
  let status = (attrs.status || "").toLowerCase();
  if (!status) {
    if (eventName === "subscription_cancelled") status = "cancelled";
    else if (eventName === "subscription_expired") status = "expired";
    else if (eventName === "subscription_payment_failed") status = "past_due";
    else status = "active";
  }

  const nowIso = new Date().toISOString();
  await db.prepare(
    `INSERT INTO subscriptions (
       user_id, provider, external_subscription_id, external_customer_id,
       variant_id, status, renews_at, ends_at,
       customer_portal_url, update_payment_url, updated_at
     )
     VALUES (?, 'lemonsqueezy', ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       external_subscription_id = COALESCE(excluded.external_subscription_id, subscriptions.external_subscription_id),
       external_customer_id = COALESCE(excluded.external_customer_id, subscriptions.external_customer_id),
       variant_id = COALESCE(excluded.variant_id, subscriptions.variant_id),
       status = excluded.status,
       renews_at = excluded.renews_at,
       ends_at = excluded.ends_at,
       customer_portal_url = COALESCE(excluded.customer_portal_url, subscriptions.customer_portal_url),
       update_payment_url = COALESCE(excluded.update_payment_url, subscriptions.update_payment_url),
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    externalSubId,
    attrs.customer_id !== undefined ? String(attrs.customer_id) : null,
    attrs.variant_id !== undefined ? String(attrs.variant_id) : null,
    status,
    attrs.renews_at ?? null,
    attrs.ends_at ?? null,
    attrs.urls?.customer_portal ?? null,
    attrs.urls?.update_payment_method ?? null,
    nowIso,
  );

  logEvent("info", "lemonsqueezy_subscription_synced", {
    userId,
    eventName,
    status,
    externalSubId,
  });
  sendJson(res, 200, { ok: true });
}
