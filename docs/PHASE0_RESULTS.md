# Phase 0 results — iPhone field test

> **Status:** Pending real-device test. Agent cannot validate camera scan reliability without your iPhone run.

## How to complete this doc

After scanning 20–30 products at home, fill the table:

| Engine | Success count | Fail / timeout | Avg ms (first read) | Notes (glare, small codes, torch) |
|--------|---------------|--------------|---------------------|-----------------------------------|
| ZXing | | | | |
| html5-qrcode | | | | |

**Go / no-go:** If ≥ ~80% of items read in &lt; 2s with either engine → **go** for web PWA scanning. Otherwise → **no-go**, prioritize Capacitor native scanner.

## Desktop smoke test (agent)

Run after `npm install && npm run build`:

- [ ] Production build succeeds
- [ ] Dev server serves HTTPS (`@vitejs/plugin-basic-ssl`)

## Checklist (tester)

- [ ] iPhone Safari, site opened via `https://<LAN-IP>:5173` (trust cert warning once)
- [ ] Camera permission granted
- [ ] EAN-13 from kitchen products matches physical label
- [ ] Test manual reference `7290013883407` typed/printed if product available
- [ ] Low light + torch (ZXing button if available)
- [ ] Curved bottles / reflective plastic noted in table

## Preliminary technical notes (pre-field)

- Safari **does not** expose `BarcodeDetector`; JS libraries are required.
- `getUserMedia` requires **secure context** (HTTPS or localhost).
- Torch via `MediaTrackConstraints` is inconsistent; native wrapper may be needed for dark pantries.
- Duplicate suppressions: app ignores same code within 2s to reduce log spam in continuous scan.