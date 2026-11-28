# Pantry inventory (Israel) — Phase 0 scan spike

Mobile-first PWA spike for EAN-13 barcode scanning (Israeli prefix 729).

## Phase 0 — run on iPhone

1. Install deps: `npm install`
2. Start dev server with HTTPS and LAN binding:

   ```bash
   npm run dev:host
   ```

3. On the Mac, note the **Network** URL (e.g. `https://192.168.x.x:5173`).
4. On iPhone Safari, open that URL, allow camera, scan 20–30 home products.
5. Toggle **ZXing** vs **html5-qrcode** and compare time-to-first-read in the log.

### Pass criteria (from project plan)

- Most barcodes read in under ~2 seconds without fiddling.
- If both libraries fail consistently → plan Capacitor + native scanner instead.

### Test barcode

`7290013883407` — use for manual-entry fallback testing in Phase 2.

## Docs

- [docs/PRICE_FILES.md](docs/PRICE_FILES.md) — Israeli price transparency sources
- [docs/STACK.md](docs/STACK.md) — proposed stack and repo layout

## Open questions

- Personal use only vs public release (data licensing).
- Multi-user household sharing in v1?