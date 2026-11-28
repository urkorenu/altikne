# Israeli supermarket price files — research notes

**Law:** תקנות קידום התחרות בענף המזון (שקיפות מחירים), התשע״ה–2014  
**Overview (gov):** [שקיפות מחירים](https://www.gov.il/he/departments/legalInfo/cpfta_prices_regulations)

Large food retailers must publish **XML** files (also downloadable as gzip/deflate) on their websites:

| File kind | Naming pattern (typical) | Purpose |
|-----------|---------------------------|---------|
| Stores | `Stores` + timestamp | Chain / sub-chain / store metadata |
| Price full | `PriceFull` + timestamp | Daily snapshot of all items per store |
| Price delta | `Price` + timestamp | Intraday updates since store open |
| Promo full / delta | `PromoFull` / `Promo` | Promotions |

**Update cadence:** Full price + promo files by store opening; delta files within ~1 hour of POS changes.

**Retention:** Chains must keep files ~3 months (regulation); portals may expose less history.

## XML item fields (product pipeline)

Government schema (appendix 2) maps to XML tags used in practice:

| XML field | Use in pantry app |
|-----------|-------------------|
| `ItemCode` | Barcode (EAN-13) or chain internal code (8 digits max for internal) |
| `ItemType` | `0` = internal, `1` = barcode on package (prefer `1` for scanning) |
| `ItemName` | Hebrew product name |
| `ManufacturerName` | Manufacturer / importer |
| `Quantity`, `UnitQty`, `UnitOfMeasure` | Pack size |
| `bIsWeighted` | Weighted / loose goods — often no shared GTIN |
| `ItemPrice`, `UnitOfMeasurePrice` | Price (not needed for inventory MVP) |

**Join key for catalog:** `ItemCode` where `ItemType` indicates external barcode; normalize UPC-12 / EAN-13 to GTIN-14 when deduping across chains (see `rxradar/israeli-prices`).

## Portal landscape

Data is **public** but **fragmented** across ~30 chains with different:

- Portal hosts (self-hosted, Cerberus, Bina, Laib, etc.)
- File listing HTML/API quirks
- Encodings (UTF-8, UTF-8 BOM, UTF-16)
- gzip wrappers

### Example portal URLs (verify live before production)

| Chain | Notes |
|-------|--------|
| Shufersal | `https://prices.shufersal.co.il/` — signed/expiring download URLs |
| Cerberus group (Rami Levy, Yochananof, Tiv Taam, Osher Ad, …) | `https://url.retail.publishedprices.co.il/` |
| Victory / Mahsanei Hashuk / Het Cohen | Laib catalog adapters |
| Good Pharm, King Store, … | Bina portals |

Exact store IDs differ per chain; ingestion should pick **one representative store per chain** (or national online store) for **product master**, not live pricing.

## Terms of use

- Files are published for **price transparency** under Israeli competition law.
- **Personal / household app:** generally low risk if data is not republished as a commercial price comparison product without legal review.
- **Public App Store app:** confirm with counsel whether repackaging chain XML into a searchable product DB counts as permitted reuse vs competitive resale of their feeds.
- Respect chain `robots.txt` / rate limits; prefer off-peak scheduled jobs.

## Recommended ingestion libraries (maintained)

| Project | Language | Coverage | Notes |
|---------|----------|----------|-------|
| [rxradar/israeli-prices](https://github.com/rxradar/israeli-prices) | Python | 31/32 chains, typed models | MIT; best fit for **parse + normalize** in Phase 1 |
| [OpenIsraeliSupermarkets/israeli-supermarket-scarpers](https://github.com/OpenIsraeliSupermarkets/israeli-supermarket-scarpers) | Python | Broad scraper list | Download-focused; typo in package name `scarper` |
| [il-supermarket-scraper](https://pypi.org/project/il-supermarket-scraper/) | Python | Wrapper around above | Disk-based scraping |
| [@skills-il/supermarket-prices-mcp](https://www.npmjs.com/package/@skills-il/supermarket-prices-mcp) | Node | MCP / tooling | Useful for exploration, not batch ETL |

**Legacy / stale:** `ganoti/prices` (GitHub not maintained), older one-chain scripts on GitHub — prefer `israeli-prices` for new work.

## Suggested Phase 1 pipeline

```text
list_files(chain, PriceFull) → download(gz) → parse XML
  → filter item_type == external barcode
  → normalize GTIN / strip leading zeros
  → map fields → products row
  → dedupe by barcode (longest name / latest PriceUpdateDate wins)
  → upsert products table
```

**Chains for coverage MVP:** Shufersal + Rami Levy + Victory + Yochananof (+ Super-Pharm for non-food).

**Metrics:** % of ~30 home barcodes found; % with Hebrew name + quantity.

## Fallback lookup order (runtime)

1. Local `products` table  
2. [Open Food Facts](https://world.openfoodfacts.org/) / Open Products Facts API  
3. User manual entry → upsert local `products` (source = `user`)