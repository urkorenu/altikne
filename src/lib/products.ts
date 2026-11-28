export type Product = {
  barcode: string;
  name: string;
  manufacturer?: string | null;
  quantity?: string | null;
  unit?: string | null;
  source: string;
};

export type LookupResult = {
  product: Product | null;
  lookupMs: number;
};

export async function fetchCatalogHealth(): Promise<number | null> {
  try {
    const res = await fetch("/api/health");
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as { productCount?: number };
    return typeof data.productCount === "number" ? data.productCount : null;
  } catch {
    return null;
  }
}

async function lookupLocalCatalog(barcode: string): Promise<Product | null> {
  try {
    const res = await fetch(`/api/products/${encodeURIComponent(barcode)}`);
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as Product;
  } catch {
    return null;
  }
}

async function lookupOpenFoodFacts(barcode: string): Promise<Product | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4500);
  try {
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=product_name,product_name_he,brands,quantity`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      status?: number;
      product?: {
        product_name_he?: string;
        product_name?: string;
        brands?: string;
        quantity?: string;
      };
    };
    if (data.status !== 1 || !data.product) {
      return null;
    }
    const name = (
      data.product.product_name_he ||
      data.product.product_name ||
      ""
    ).trim();
    if (!name) {
      return null;
    }
    return {
      barcode,
      name,
      manufacturer: data.product.brands?.trim() || null,
      quantity: data.product.quantity?.trim() || null,
      unit: null,
      source: "openfoodfacts",
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function lookupProduct(barcode: string): Promise<LookupResult> {
  const start = performance.now();

  const local = await lookupLocalCatalog(barcode);
  if (local) {
    return { product: local, lookupMs: Math.round(performance.now() - start) };
  }

  const off = await lookupOpenFoodFacts(barcode);
  if (off) {
    // Cache Open Food Facts hit in local SQLite (best effort).
    void saveProduct(off).catch(() => {});
    return { product: off, lookupMs: Math.round(performance.now() - start) };
  }

  return { product: null, lookupMs: Math.round(performance.now() - start) };
}

export async function saveProduct(product: Product): Promise<Product> {
  const res = await fetch("/api/products", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(product),
  });
  if (!res.ok) {
    throw new Error(`Failed to save product (${res.status})`);
  }
  return (await res.json()) as Product;
}

export async function logScanToServer(payload: {
  barcode: string;
  engine: string;
  format: string;
  ms: number;
  validEan13: boolean;
  productName?: string | null;
  productSource?: string | null;
}): Promise<void> {
  try {
    await fetch("/api/scan-log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // non-fatal logging failure
  }
}

export function formatSourceLabel(source: string): string {
  const map: Record<string, string> = {
    shufersal: "שופרסל",
    "rami-levy": "רמי לוי",
    victory: "ויקטורי",
    yochananof: "יוחננוף",
    "super-pharm": "סופר-פארם",
    openfoodfacts: "Open Food Facts",
    user: "הזנה ידנית",
  };
  return map[source] ?? source;
}

