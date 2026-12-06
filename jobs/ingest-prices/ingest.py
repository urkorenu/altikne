#!/usr/bin/env python3
"""Ingest Israeli supermarket PriceFull XML files from all supported chains into Postgres.

Connection string comes from --database-url or the DATABASE_URL env var (same Neon database the app uses).
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
import sys
from datetime import datetime, timezone

import httpx
import psycopg
import israeli_prices as ilp
from israeli_prices.core.http import HttpClient, USER_AGENT


def init_db(database_url: str) -> psycopg.Connection:
    conn = psycopg.connect(database_url, autocommit=True)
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
    conn.execute("CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS chains (
            slug TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            name_he TEXT NOT NULL,
            product_count INTEGER NOT NULL DEFAULT 0,
            last_ingested_at TEXT
        );
        """
    )
    return conn


def make_http_client(verify_ssl: bool = True, timeout: float = 15.0) -> HttpClient:
    client = HttpClient(timeout=timeout, retries=1)
    if not verify_ssl:
        client._client.close()
        client._client = httpx.Client(
            timeout=timeout,
            headers={"User-Agent": USER_AGENT},
            follow_redirects=True,
            verify=False,
        )
    return client


def pick_representative_file(adapter) -> ilp.FileRef | None:
    refs: list[ilp.FileRef] = []
    for ref in adapter.iter_files(file_type=ilp.FileType.PRICE_FULL):
        refs.append(ref)
        if len(refs) >= 12:
            break
    if not refs:
        return None
    sized = [r for r in refs if getattr(r, "size", None)]
    if sized:
        return max(sized, key=lambda r: r.size)
    return refs[0]


def fetch_chain_items(chain_slug: str) -> tuple[str, str, list[ilp.PriceItem]]:
    """Fetch and parse one representative PriceFull file for a chain."""
    for verify_ssl in (True, False):
        http_client = make_http_client(verify_ssl=verify_ssl)
        try:
            adapter = ilp.get_adapter(chain_slug, client=http_client)
            ref = pick_representative_file(adapter)
            if ref is None:
                return chain_slug, "", []
            payload = adapter.download(ref)
            price_file = ilp.parse(payload)
            return chain_slug, ref.name, price_file.items
        except Exception as exc:
            msg = str(exc)
            if verify_ssl and (
                "CERTIFICATE_VERIFY_FAILED" in msg
                or "SSL" in msg
                or "certificate" in msg.lower()
            ):
                continue
            raise
        finally:
            http_client.close()
    return chain_slug, "", []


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
    conn: psycopg.Connection,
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
        barcode = raw_code if len(raw_code) in (8, 12, 13) else (raw_code.lstrip("0") or raw_code)
        manufacturer = clean_text(item.manufacturer)
        qty, unit = format_quantity(item)
        prev = rows.get(gtin14)
        if prev is None or len(name) > len(prev[2]):
            rows[gtin14] = (gtin14, barcode, name, manufacturer, qty, unit, chain, now)

    row_list = list(rows.values())
    chunk_size = 500
    for start in range(0, len(row_list), chunk_size):
        chunk = row_list[start : start + chunk_size]
        with conn.transaction():
            conn.cursor().executemany(
                """
                INSERT INTO products (gtin14, barcode, name, manufacturer, quantity, unit, source, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT(gtin14) DO UPDATE SET
                    name = CASE
                        WHEN products.source = 'user' THEN products.name
                        WHEN char_length(excluded.name) > char_length(products.name) THEN excluded.name
                        ELSE products.name
                    END,
                    manufacturer = COALESCE(products.manufacturer, excluded.manufacturer),
                    quantity = COALESCE(products.quantity, excluded.quantity),
                    unit = COALESCE(products.unit, excluded.unit),
                    source = CASE
                        WHEN products.source = 'user' THEN products.source
                        WHEN char_length(excluded.name) > char_length(products.name) THEN excluded.source
                        ELSE products.source
                    END,
                    updated_at = excluded.updated_at;
                """,
                chunk,
            )
            upserted += len(chunk)

    return seen, upserted


def main() -> int:
    implemented_chains = ilp.list_chains(implemented_only=True)
    chain_by_slug = {c.slug: c for c in implemented_chains}

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--chains",
        nargs="+",
        default=[c.slug for c in implemented_chains],
        help="Chain slugs to ingest (defaults to all implemented Israeli chains)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="Number of parallel chain downloaders",
    )
    parser.add_argument(
        "--database-url",
        default=os.environ.get("DATABASE_URL"),
        help="Postgres connection string (defaults to $DATABASE_URL)",
    )
    args = parser.parse_args()
    if not args.database_url:
        print("DATABASE_URL (or --database-url) is required", file=sys.stderr)
        return 2

    conn = init_db(args.database_url)
    with conn.transaction():
        for c in implemented_chains:
            conn.execute(
                """
                INSERT INTO chains (slug, name, name_he)
                VALUES (%s, %s, %s)
                ON CONFLICT(slug) DO UPDATE SET
                    name = excluded.name,
                    name_he = excluded.name_he;
                """,
                (c.slug, c.name, c.name_he),
            )

    print(f"Ingesting {len(args.chains)} Israeli chains with {args.workers} workers...", flush=True)
    succeeded = 0
    failed: list[tuple[str, str]] = []

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        future_map = {
            pool.submit(fetch_chain_items, slug): slug for slug in args.chains
        }
        for future in as_completed(future_map):
            slug = future_map[future]
            try:
                _, filename, items = future.result()
                if not items:
                    print(f"[{slug}] no PriceFull items returned, skipping", flush=True)
                    failed.append((slug, "empty"))
                    continue
                seen, upserted = upsert_items(conn, slug, items)
                now = datetime.now(timezone.utc).isoformat()
                with conn.transaction():
                    conn.execute(
                        """
                        UPDATE chains
                        SET product_count = %s, last_ingested_at = %s
                        WHERE slug = %s
                        """,
                        (upserted, now, slug),
                    )
                label = chain_by_slug[slug].name_he if slug in chain_by_slug else slug
                print(
                    f"[{slug}] ({label}) {filename} -> {len(items)} rows, {upserted} unique GTINs",
                    flush=True,
                )
                succeeded += 1
            except Exception as exc:
                print(f"[{slug}] ERROR: {exc}", file=sys.stderr, flush=True)
                failed.append((slug, str(exc)))

    total = conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]
    print(
        f"\nCatalog ready — {total:,} total unique products "
        f"({succeeded}/{len(args.chains)} chains succeeded).",
        flush=True,
    )
    if failed:
        print(f"Skipped/failed chains ({len(failed)}): {[f[0] for f in failed]}", flush=True)

    for test_code in ("3560071352776", "3560070800292", "7290000188355"):
        sample = conn.execute(
            "SELECT barcode, name, manufacturer, quantity, unit, source FROM products WHERE barcode = %s",
            (test_code,),
        ).fetchone()
        print(f"Check {test_code}: {sample or 'not found'}")

    conn.close()
    return 0 if succeeded > 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
