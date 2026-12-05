export type Product = {
  barcode: string;
  name: string;
  manufacturer?: string | null;
  quantity?: string | null;
  unit?: string | null;
  source: string;
  source_name_he?: string | null;
};

export type InventoryItem = {
  gtin14: string;
  barcode: string;
  quantity: number;
  min_quantity: number;
  location: string;
  expiry_date: string | null;
  notes: string | null;
  updated_at: string;
  name: string | null;
  manufacturer: string | null;
  pack_quantity: string | null;
  pack_unit: string | null;
  source: string | null;
  source_name_he: string | null;
};

export type CatalogHealth = {
  productCount: number;
  chainCount: number;
  chains: Record<string, string>;
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type LookupResult = {
  product: Product | null;
  inventory: InventoryItem | null;
  lookupMs: number;
};

export const LOCATIONS = ["מזווה", "מקרר", "מקפיא", "אחר"] as const;

export async function fetchCatalogHealth(): Promise<CatalogHealth | null> {
  try {
    const res = await fetch("/api/health", { credentials: "same-origin" });
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as CatalogHealth;
  } catch {
    return null;
  }
}

async function lookupLocalCatalog(
  barcode: string,
): Promise<{ product: Product; inventory: InventoryItem | null } | null> {
  const res = await fetch(`/api/products/${encodeURIComponent(barcode)}`, {
    credentials: "same-origin",
  });
  if (res.status === 401 || res.status === 402) {
    throw new ApiError(res.status, `Access required (${res.status})`);
  }
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as Product & {
    inventory?: InventoryItem | null;
  };
  const { inventory = null, ...product } = data;
  return { product, inventory };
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
    return {
      product: local.product,
      inventory: local.inventory,
      lookupMs: Math.round(performance.now() - start),
    };
  }

  const off = await lookupOpenFoodFacts(barcode);
  if (off) {
    void saveProduct(off).catch(() => {});
    return {
      product: off,
      inventory: null,
      lookupMs: Math.round(performance.now() - start),
    };
  }

  return {
    product: null,
    inventory: null,
    lookupMs: Math.round(performance.now() - start),
  };
}

export async function saveProduct(product: Product): Promise<Product> {
  const res = await fetch("/api/products", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(product),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to save product (${res.status})`);
  }
  return (await res.json()) as Product;
}

export async function fetchInventory(): Promise<InventoryItem[]> {
  const res = await fetch("/api/inventory", { credentials: "same-origin" });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to fetch inventory (${res.status})`);
  }
  const data = (await res.json()) as { items: InventoryItem[] };
  return data.items;
}

export async function fetchShoppingList(): Promise<InventoryItem[]> {
  const res = await fetch("/api/shopping-list", { credentials: "same-origin" });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to fetch shopping list (${res.status})`);
  }
  const data = (await res.json()) as { items: InventoryItem[] };
  return data.items;
}

export async function adjustInventory(params: {
  barcode: string;
  delta: number;
  location?: string;
  minQuantity?: number;
  expiryDate?: string | null;
  engine?: string;
  ms?: number;
}): Promise<InventoryItem> {
  const res = await fetch("/api/inventory/adjust", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to adjust inventory (${res.status})`);
  }
  const data = (await res.json()) as { item: InventoryItem };
  return data.item;
}

export async function addManualItem(params: {
  name: string;
  quantity?: number;
  location?: string;
  minQuantity?: number;
  expiryDate?: string | null;
}): Promise<InventoryItem> {
  const res = await fetch("/api/inventory/manual", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to add item (${res.status})`);
  }
  const data = (await res.json()) as { item: InventoryItem };
  return data.item;
}

export async function updateInventoryItem(
  barcode: string,
  patch: Partial<{
    quantity: number;
    min_quantity: number;
    location: string;
    expiry_date: string | null;
    notes: string | null;
  }>,
): Promise<InventoryItem> {
  const res = await fetch(`/api/inventory/${encodeURIComponent(barcode)}`, {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to update item (${res.status})`);
  }
  const data = (await res.json()) as { item: InventoryItem };
  return data.item;
}

export async function deleteInventoryItem(barcode: string): Promise<void> {
  const res = await fetch(`/api/inventory/${encodeURIComponent(barcode)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to delete item (${res.status})`);
  }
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
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // non-fatal logging failure
  }
}

export function formatSourceLabel(
  source: string | null | undefined,
  sourceNameHe?: string | null,
  chainMap?: Record<string, string>,
): string {
  if (!source) {
    return "";
  }
  if (sourceNameHe) {
    return sourceNameHe;
  }
  if (chainMap?.[source]) {
    return chainMap[source];
  }
  const fallback: Record<string, string> = {
    openfoodfacts: "Open Food Facts",
    user: "הזנה ידנית",
  };
  return fallback[source] ?? source;
}

let sharedAudioCtx: AudioContext | null = null;

function setPlaybackAudioSession() {
  try {
    const nav = navigator as Navigator & {
      audioSession?: { type: string };
    };
    if (nav.audioSession && nav.audioSession.type !== "playback") {
      nav.audioSession.type = "playback";
    }
  } catch {
    // unsupported browser
  }
}

function getSharedAudioContext(): AudioContext | null {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) {
    return null;
  }
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

/**
 * Unlock Web Audio synchronously inside a user gesture (required by iOS Safari)
 * so subsequent async barcode scan callbacks always produce sound reliably.
 */
export function unlockScanAudio() {
  try {
    setPlaybackAudioSession();
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }
    if (ctx.state !== "running") {
      void ctx.resume().catch(() => {});
      // Play a 1-sample silent buffer to unlock/re-activate the audio session on iOS.
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
    }
  } catch {
    // ignore if audio unavailable
  }
}

export function playScanBeep(positive = true) {
  try {
    setPlaybackAudioSession();
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }

    const scheduleTone = () => {
      const now = ctx.currentTime + 0.005;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(positive ? 920 : 440, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);

      if (!positive) {
        // Subtle second low tone for "not found"
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = "sine";
        osc2.frequency.setValueAtTime(340, now + 0.14);
        gain2.gain.setValueAtTime(0.0001, now + 0.14);
        gain2.gain.linearRampToValueAtTime(0.15, now + 0.15);
        gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        osc2.connect(gain2);
        gain2.connect(ctx.destination);
        osc2.start(now + 0.14);
        osc2.stop(now + 0.26);
      }
    };

    // Handle both "suspended" and Safari-specific "interrupted" states.
    if (ctx.state !== "running") {
      void ctx.resume().then(scheduleTone).catch(() => {});
    } else {
      scheduleTone();
    }
  } catch {
    // ignore audio failure
  }
}
