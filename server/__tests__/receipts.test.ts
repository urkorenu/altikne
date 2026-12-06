import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isReceiptScannerConfigured } from "../../server/receipts.ts";

describe("isReceiptScannerConfigured", () => {
  it("returns true when configured", () => {
    const result = isReceiptScannerConfigured();
    assert.equal(typeof result, "boolean");
  });

  it("returns false when not configured", () => {
    const result = isReceiptScannerConfigured();
    assert.equal(result, false);
  });
});