#!/usr/bin/env python3
"""Ingest Israeli supermarket PriceFull XML files into a local SQLite product catalog."""

from __future__ import annotations

import argparse
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

import israeli_prices as ilp

DEFAULT_CHAINS = [
    "shufersal",
    "rami-levy",
    "victory",
    "yochananof",
    "super-pharm",
]


def init_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS products (
            gtin14 TEXT PRIMARY KEY,
            barcode TEXT NOT NULL,
            name TEXT NOT NULL,
            manufacturer TEXT,
            quantity TEXT,
            unit TEXT,
            source TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);"
    )
    conn.commit()
    return conn


def pick_representative_file(chain: str) -> ilp.FileRef | None:
    refs = ilp.list_files(chain, file_type=ilp.FileType.PRICE_FULL, limit=12)
    if not refs:
        return None
    # Prefer the largest file among the recent snapshots to capture a full-size store.
    sized = [r for r in refs if getattr(r, "size", None)]
    if sized:
        return max(sized, key=lambda r: r.size)
    return refs[0]


def format_quantity(item: ilp.PriceItem) -> tuple[str | None, str | None]:
    qty = None
    if item.quantity is not None:
        normalized = item.quantity.normalize()
        qty = format(normalized, "f")
        if "." in qty:
            qty = qty.rstrip("0").rstrip(".")
    unit = (item.unit_qty or item.unit_of_measure or "").strip() or None
    return qty, unit


def clean_text(value: str | None) -> str | None:
    if not value:
        return None
    text = " ".join(value.split()).strip()
    return text or None


def upsert_items(
    conn: sqlite3.Connection,
    chain: str,
    items: list[ilp.PriceItem],
) -> tuple[int, int]:
    now = datetime.now(timezone.utc).isoformat()
    seen = 0
    upserted = 0

    rows: dict[str, tuple[str, str, str, str | None, str | None, str | None, str, str]] = {}
    for item in items:
        raw_code = (item.item_code or "").strip()
        gtin14 = ilp.to_gtin14(raw_code)
        if not gtin14:
            continue
        name = clean_text(item.name) or clean_text(item.manufacturer_description)
        if not name:
            continue
        seen += 1
        barcode = raw_code.lstrip("0") or raw_code
        if len(raw_code) in (8, 12, 13):
            barcode = raw_code
        manufacturer = clean_text(item.manufacturer)
        qty, unit = format_quantity(item)
        prev = rows.get(gtin14)
        if prev is None or len(name) > len(prev[2]):
            rows[gtin14] = (gtin14, barcode, name, manufacturer, qty, unit, chain, now)

    with conn:
        for row in rows.values():
            conn.execute(
                """
                INSERT INTO products (gtin14, barcode, name, manufacturer, quantity, unit, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(gtin14) DO UPDATE SET
                    name = CASE
                        WHEN products.source = 'user' THEN products.name
                        WHEN length(excluded.name) > length(products.name) THEN excluded.name
                        ELSE products.name
                    END,
                    manufacturer = COALESCE(products.manufacturer, excluded.manufacturer),
                    quantity = COALESCE(products.quantity, excluded.quantity),
                    unit = COALESCE(products.unit, excluded.unit),
                    source = CASE
                        WHEN products.source = 'user' THEN products.source
                        WHEN length(excluded.name) > length(products.name) THEN excluded.source
                        ELSE products.source
                    END,
                    updated_at = excluded.updated_at;
                """,
                row,
            )
            upserted += 1

    return seen, upserted


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--chains",
        nargs="+",
        default=DEFAULT_CHAINS,
        help="Chain slugs to ingest",
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "data" / "pantry.db",
        help="Output SQLite DB path",
    )
    args = parser.parse_args()

    conn = init_db(args.db)
    succeeded = 0

    for chain in args.chains:
        print(f"[{chain}] listing PriceFull files...", flush=True)
        try:
            ref = pick_representative_file(chain)
            if ref is None:
                print(f"[{chain}] no PriceFull files found, skipping", flush=True)
                continue
            print(f"[{chain}] downloading {ref.name}...", flush=True)
            payload = ilp.download(ref)
            price_file = ilp.parse(payload)
            seen, upserted = upsert_items(conn, chain, price_file.items)
            print(
                f"[{chain}] parsed {len(price_file.items)} rows, "
                f"{seen} valid GTINs, upserted {upserted} unique products",
                flush=True,
            )
            succeeded += 1
        except Exception as exc:
            print(f"[{chain}] ERROR: {exc}", file=sys.stderr, flush=True)

    total = conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]
    print(f"\nCatalog ready at {args.db} — {total} total unique products ({succeeded}/{len(args.chains)} chains succeeded).")

    sample = conn.execute(
        "SELECT barcode, name, manufacturer, quantity, unit, source FROM products WHERE barcode = ?",
        ("7290013883407",),
    ).fetchone()
    if sample:
        print(f"Test barcode 7290013883407 FOUND: {sample}")
    else:
        print("Test barcode 7290013883407 not in ingested chains (will fall back to OFF/manual).")

    conn.close()
    return 0 if succeeded > 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

