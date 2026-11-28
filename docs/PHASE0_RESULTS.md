# Phase 0 results — iPhone field test

> **Status:** **GO (Web PWA + ZXing).** Tested on iPhone Safari over LAN HTTPS; ZXing outperformed `html5-qrcode` and `html5-qrcode` has been removed.

## Field test results (`data/scans.jsonl`)

| Engine | Unique products scanned | Catalog resolved | First-read speed | Decision / notes |
|--------|-------------------------|------------------|------------------|------------------|
| **ZXing (`@zxing/browser`)** | 6 | 5/6 (Shufersal, Victory, Super-Pharm, Open Food Facts) | ~2.2–4.5s | **Selected.** Reliable EAN-13 reads on iPhone Safari; `TRY_HARDER` + `facingMode: environment`. |
| `html5-qrcode` | 2 | 1/2 | ~4.8–7.4s | **Dropped.** Slower and less reliable than ZXing. |

### Observed catalog coverage notes
- Local SQLite catalog (`19,800` products from Shufersal, Victory, Super-Pharm) resolved 4/6 products immediately in Hebrew.
- Open Food Facts resolved 1/2 remaining products (`3560070800292`, Carrefour house brand).
- Both `356007...` items are Carrefour private-label barcodes — adding `carrefour` to `jobs/ingest-prices/ingest.py` will improve coverage further.

**Go / no-go:** **GO** for web PWA scanning with `@zxing/browser`.

## Desktop smoke test (agent)

Run after `npm install && npm run build`:

- [x] Production build succeeds
- [x] Dev server serves HTTPS (`@vitejs/plugin-basic-ssl`)

## Checklist (tester)

- [x] iPhone Safari, site opened via `https://<LAN-IP>:5173` (trust cert warning once)
- [x] Camera permission granted
- [x] EAN-13 from kitchen products matches physical label
- [ ] Test manual reference `7290013883407` typed/printed if product available
- [ ] Low light + torch (ZXing button if available)
- [ ] Curved bottles / reflective plastic noted in table

## Preliminary technical notes (pre-field)

- Safari **does not** expose `BarcodeDetector`; JS libraries are required.
- `getUserMedia` requires **secure context** (HTTPS or localhost).
- Torch via `MediaTrackConstraints` is inconsistent; native wrapper may be needed for dark pantries.
- Duplicate suppressions: app ignores same code within 2s to reduce log spam in continuous scan.