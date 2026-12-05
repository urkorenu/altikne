import { ApiError, type InventoryItem } from "./products";

export type ParsedReceiptItem = {
  name: string;
  barcode: string | null;
  quantity: number;
  unit: string | null;
  location: string;
  matchedCatalog: boolean;
};

export type ParsedReceiptResult = {
  storeName: string | null;
  items: ParsedReceiptItem[];
};

/**
 * Downscale a mobile receipt photo on an offscreen canvas (max 1600px)
 * so iPhone 10MB photos compress down to ~250-450KB JPEG while keeping
 * small Hebrew thermal-printer text razor sharp.
 */
export async function compressReceiptImage(
  file: File,
): Promise<{ imageBase64: string; mimeType: string; previewUrl: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = dataUrl;
    });

    const MAX_DIM = 1600;
    let { naturalWidth: w, naturalHeight: h } = img;
    if (w > MAX_DIM || h > MAX_DIM) {
      const scale = MAX_DIM / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas unavailable");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const compressedDataUrl = canvas.toDataURL("image/jpeg", 0.84);
    const base64 = compressedDataUrl.split(",")[1] ?? "";
    return {
      imageBase64: base64,
      mimeType: "image/jpeg",
      previewUrl: compressedDataUrl,
    };
  } catch {
    // Fallback to original file if canvas cannot decode (e.g. raw HEIC on non-Safari)
    const commaIdx = dataUrl.indexOf(",");
    const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    return {
      imageBase64: base64,
      mimeType: file.type || "image/jpeg",
      previewUrl: dataUrl,
    };
  }
}

export async function parseReceiptPhoto(params: {
  imageBase64: string;
  mimeType: string;
}): Promise<ParsedReceiptResult> {
  const res = await fetch("/api/receipts/parse", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? `Receipt parse failed (${res.status})`);
  }
  return (await res.json()) as ParsedReceiptResult;
}

export async function importReceiptItems(
  items: Array<{
    name: string;
    barcode?: string | null;
    quantity: number;
    unit?: string | null;
    location: string;
  }>,
): Promise<{ importedCount: number; items: InventoryItem[] }> {
  const res = await fetch("/api/inventory/batch", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `Batch import failed (${res.status})`);
  }
  return (await res.json()) as { importedCount: number; items: InventoryItem[] };
}
