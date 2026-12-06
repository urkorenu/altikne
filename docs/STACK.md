# Proposed stack and repository structure

## Decision summary

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Frontend | **Vite + React + TypeScript** | Fast PWA iteration; Phase 0 already started in `item-scanner/` |
| Scanning (web) | **ZXing primary**, html5-qrcode alternate | Compare on real iPhone; native later if web fails |
| Backend | **Node + Fastify + TypeScript** | Shared language with frontend; simple JSON API |
| DB (dev → prod) | **SQLite** (dev) → **PostgreSQL** (prod) | One schema via Drizzle ORM; easy local start |
| Product ETL | **Python micro-job** using `israeli-prices` | Best chain coverage; run on cron (GitHub Actions or home server) |
| Auth (v1) | **Magic link** (email) household-scoped | Family sharing without passwords; passkeys in v1.1 |
| Hosting | **Vercel** (static PWA on CDN + one Node Function for the API) + **Neon Postgres** | HTTPS + camera; Israel latency acceptable for personal use |

## Monorepo layout (target)

```text
pantry/                          # rename from item-scanner when Phase 1 starts
├── apps/
│   ├── web/                     # PWA (current Phase 0 → Phase 2 UI)
│   └── api/                     # Fastify REST + auth
├── packages/
│   └── shared/                  # Zod schemas, barcode utils, API types
├── jobs/
│   └── ingest-prices/           # Python: israeli-prices → Postgres/SQLite export
├── docs/
│   ├── PRICE_FILES.md
│   ├── STACK.md
│   └── PHASE0_RESULTS.md        # fill after iPhone test
├── docker-compose.yml           # Postgres for local api
└── package.json                 # npm workspaces
```

**Now:** single-package spike at repo root `item-scanner/` to avoid premature monorepo churn. Migrate when Phase 1 API lands.

## API sketch (Phase 1+)

```text
GET  /health
GET  /products/:barcode          # 404 → client tries OFF then manual
POST /products                   # manual catalog contrib (auth)
GET  /inventory                  # household scope
POST /inventory                  # add / adjust
POST /scan-events                # optional analytics
POST /auth/magic-link
GET  /auth/callback
```

## Data model (Drizzle)

Matches project plan:

- `products(barcode PK, name, manufacturer, quantity, unit, source, updated_at)`
- `households`, `users`, `household_members`
- `inventory_items(household_id, barcode, quantity, expiry_date, location, min_quantity, updated_at)`
- `scan_events(household_id, barcode, delta, ts)`

## PWA (Phase 2)

- `vite-plugin-pwa` with **network-first** API, cache static shell only (inventory lives on server per Safari storage eviction note).
- `manifest.webmanifest` Hebrew `lang`, `dir: rtl`, icons 192/512.
- Install prompt after first successful scan.

## iOS (Phase 4)

- **Capacitor** wrapping `apps/web` build.
- `@capacitor-mlkit/barcode-scanning` or similar for VisionKit.
- Same API backend.

## Next steps after Phase 0 gate

1. Record results in `docs/PHASE0_RESULTS.md`.
2. If **go:** scaffold `apps/api` + Drizzle + `GET /products/:barcode` with seed from one `PriceFull` ingest.
3. If **no-go:** spike Capacitor shell with native scanner only, keep web for inventory UI.