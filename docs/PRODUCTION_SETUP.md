# Production Launch Checklist — אל תקנה (altikne.com)

This guide walks through configuring `altikne.com`, Google Sign-In, Lemon Squeezy ($1/mo subscriptions), a Neon Postgres database, and deploying to Vercel.

## 1. Domain & HTTPS (`altikne.com`)

Set `APP_URL=https://altikne.com` in the Vercel project's environment variables.
Both Google OAuth verification and Lemon Squeezy require HTTPS and public legal URLs — both are built in:
- Privacy Policy: `https://altikne.com/privacy`
- Terms of Service: `https://altikne.com/terms`

### Connecting `altikne.com` on Vercel
In the Vercel project: **Settings → Domains** → add `altikne.com` and `www.altikne.com`, then add the DNS records Vercel shows at your registrar (A record for the apex, CNAME for `www`). TLS is automatic. Choose which host is canonical in the Domains settings (e.g. set `www.altikne.com` to *Redirect to `altikne.com`*); do not also add a redirect in `vercel.json`, or the two will loop.

## 2. Google Sign-In (OAuth 2.0)

1. Open [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
2. Configure the **OAuth consent screen** (External):
   - App name: `אל תקנה`
   - Authorized domain: `altikne.com`
   - App homepage: `https://altikne.com`
   - Privacy policy URL: `https://altikne.com/privacy`
   - Terms of service URL: `https://altikne.com/terms`
   - Scopes: `openid`, `email`, `profile` (all non-sensitive, no restricted-scope review required).
3. Create an **OAuth 2.0 Client ID** (Web application):
   - Authorized JavaScript origins: `https://altikne.com`
   - Authorized redirect URIs:
     - `https://altikne.com/auth/google/callback`
     - *(Optional local dev)* `https://localhost:5173/auth/google/callback`
4. Save `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as production secrets.

## 3. Lemon Squeezy Billing ($1/month)

1. Create a store in [Lemon Squeezy](https://app.lemonsqueezy.com/) (Merchant of Record — handles VAT, global tax & invoices automatically).
2. Create a subscription product (`אל תקנה`):
   - Monthly variant: **$1.00 / month** → copy its Variant ID into `LEMONSQUEEZY_VARIANT_ID`.
   - *(Optional, recommended)* Yearly variant: **$10.00 / year** → copy its Variant ID into `LEMONSQUEEZY_YEARLY_VARIANT_ID` (keeps fees under ~10% vs ~55% on $1/mo).
3. Create an API key in **Settings → API** → `LEMONSQUEEZY_API_KEY`, and note your Store ID → `LEMONSQUEEZY_STORE_ID`.
4. Create a webhook in **Settings → Webhooks**:
   - Callback URL: `https://altikne.com/api/billing/webhook`
   - Signing secret: generate a strong random string → `LEMONSQUEEZY_WEBHOOK_SECRET`
   - Subscribe to all `subscription_*` events (`subscription_created`, `subscription_updated`, `subscription_cancelled`, `subscription_resumed`, `subscription_expired`, `subscription_paused`, `subscription_unpaused`, `subscription_payment_failed`, `subscription_payment_recovered`, `subscription_payment_success`).

## 4. Database (Neon Postgres)

1. In the Vercel project: **Storage → Create Database → Neon** (or create a project at neon.tech). Pick the region closest to your Vercel Functions region.
2. Use the **pooled** connection string (host contains `-pooler`) as `DATABASE_URL` for the app.
3. The schema is created automatically on first request (`server/schema.ts`, idempotent). Neon keeps point-in-time history, which replaces Litestream backups.

### Migrating existing data from Fly (one time)
```bash
fly ssh sftp get /data/pantry.db ./pantry.db     # while the Fly app is idle / read-only
DATABASE_URL="postgres://..." npm run import:sqlite -- ./pantry.db
```
Users, households, inventory, tokens and subscriptions are copied. The product catalog is rebuilt by the ingest job (or pass `--with-catalog`).

## 5. Price catalog ingest (GitHub Actions)

`.github/workflows/ingest-prices.yml` runs `jobs/ingest-prices/ingest.py` daily and writes straight to Postgres. Add the repository secret `DATABASE_URL` (the same Neon string; the direct, non-pooled one is fine here), then run the workflow once manually (**Actions → Ingest supermarket prices → Run workflow**) to seed the catalog.

## 6. Deploy on Vercel

1. Import the repo in Vercel (framework preset: Vite; `vercel.json` already configures the build, rewrites and headers).
2. Set environment variables (Production):
   `DATABASE_URL`, `APP_URL=https://altikne.com`, `BILLING_ENABLED`, `TRIAL_DAYS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, `LEMONSQUEEZY_*`.
3. Deploy. All server routes (`/api`, `/auth`, `/oauth`, `/mcp`, `/.well-known`, `/healthz`) run in one Vercel Function (`api/index.ts`); the PWA is served from the CDN.

> Notes: rate limiting is in-memory per function instance, so it is best-effort on Vercel. Request bodies are limited to 4.5 MB by Vercel (receipt uploads are capped at 4 MB).
