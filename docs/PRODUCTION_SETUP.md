# Production Launch Checklist — אל תקנה (altikne.com)

This guide walks through configuring `altikne.com`, Google Sign-In, Lemon Squeezy ($1/mo subscriptions), Litestream SQLite backups, and deploying to Fly.io or Render.

## 1. Domain & HTTPS (`altikne.com`)

`APP_URL=https://altikne.com` is already set in `fly.toml` and `render.yaml`.
Both Google OAuth verification and Lemon Squeezy require HTTPS and public legal URLs — both are built in:
- Privacy Policy: `https://altikne.com/privacy`
- Terms of Service: `https://altikne.com/terms`

### Connecting `altikne.com` on Fly.io
After your first `fly deploy`:
```bash
fly certs create altikne.com
fly certs create www.altikne.com
fly ips list
```
Add the `A` (IPv4) and `AAAA` (IPv6) records from `fly ips list` in your domain registrar DNS for `@` (root) and `www`. Fly automatically provisions Let's Encrypt TLS certificates.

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

## 4. Litestream Continuous SQLite Backups (Cloudflare R2 or S3)

1. Create a private Cloudflare R2 (free tier up to 10GB) or AWS S3 bucket, e.g. `altikne-backups`.
2. Create an R2/S3 API token with read/write access to that bucket.
3. Set these secrets:
   - `LITESTREAM_REPLICA_URL=s3://altikne-backups/pantry.db?endpoint=https://<account-id>.r2.cloudflarestorage.com&region=auto`
   - `LITESTREAM_ACCESS_KEY_ID=<key>`
   - `LITESTREAM_SECRET_ACCESS_KEY=<secret>`

On container boot, `scripts/start.sh` automatically restores `pantry.db` from R2/S3 if the local volume is empty and continuously streams SQLite WAL changes every 10 seconds.

## 5. Deploy on Fly.io

```bash
fly volumes create pantry_data --region fra --size 1
fly secrets set \
  GOOGLE_CLIENT_ID="..." \
  GOOGLE_CLIENT_SECRET="..." \
  LEMONSQUEEZY_API_KEY="..." \
  LEMONSQUEEZY_STORE_ID="..." \
  LEMONSQUEEZY_VARIANT_ID="..." \
  LEMONSQUEEZY_WEBHOOK_SECRET="..." \
  LITESTREAM_REPLICA_URL="..." \
  LITESTREAM_ACCESS_KEY_ID="..." \
  LITESTREAM_SECRET_ACCESS_KEY="..."
fly deploy
```

> Note: `fly.toml` is configured with `memory = "1gb"` and `min_machines_running = 1` so the daily catalog refresh and live users have comfortable headroom without cold-start latency or OOMs.
