import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { isReceiptScannerConfigured } from "../receipts.ts";

describe("isReceiptScannerConfigured", () => {
  it("returns a boolean", () => {
    const result = isReceiptScannerConfigured();
    assert.equal(typeof result, "boolean");
  });
});