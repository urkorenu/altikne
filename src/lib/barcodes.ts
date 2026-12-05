/** EAN-13 check digit validation (Israeli retail uses prefix 729). */

const cache = new Map<string, boolean>();

export function isValidEan13(code: string): boolean {
  if (cache.has(code)) {
    return cache.get(code)!;
  }

  if (!/^\d{13}$/.test(code)) {
    return false;
  }

  const digits = code.split("").map(Number);
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += digits[i] * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  const result = check === digits[12];
  cache.set(code, result);
  return result;
}

export function formatScanLabel(code: string): string {
  if (code.startsWith("729")) {
    return "EAN-13 (ישראל)";
  }
  if (/^\d{13}$/.test(code)) {
    return "EAN-13";
  }
  if (/^\d{8}$/.test(code)) {
    return "EAN-8";
  }
  return "ברקוד";
}

export const TEST_BARCODE = "7290013883407";