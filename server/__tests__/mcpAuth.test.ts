import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { applyMcpCors } from "../mcpAuth.ts";

function createMockRes(): { res: ServerResponse; calls: Array<{ name: string; value: string }> } {
  const calls: Array<{ name: string; value: string }> = [];
  const res = {
    setHeader(name: string, value: string) {
      calls.push({ name, value });
    },
  } as unknown as ServerResponse;
  return { res, calls };
}

describe("applyMcpCors", () => {
  it("sets Access-Control-Allow-Origin to *", () => {
    const { res, calls } = createMockRes();
    applyMcpCors(res);
    assert.equal(calls.length, 4);
    assert.equal(calls[0].name, "Access-Control-Allow-Origin");
    assert.equal(calls[0].value, "*");
  });

  it("sets Access-Control-Allow-Methods to GET, POST, DELETE, OPTIONS", () => {
    const { res, calls } = createMockRes();
    applyMcpCors(res);
    assert.equal(calls.length, 4);
    assert.equal(calls[1].name, "Access-Control-Allow-Methods");
    assert.equal(calls[1].value, "GET, POST, DELETE, OPTIONS");
  });

  it("sets Access-Control-Allow-Headers to Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version", () => {
    const { res, calls } = createMockRes();
    applyMcpCors(res);
    assert.equal(calls.length, 4);
    assert.equal(calls[2].name, "Access-Control-Allow-Headers");
    assert.equal(calls[2].value, "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version");
  });

  it("sets Access-Control-Expose-Headers to Mcp-Session-Id, WWW-Authenticate", () => {
    const { res, calls } = createMockRes();
    applyMcpCors(res);
    assert.equal(calls.length, 4);
    assert.equal(calls[3].name, "Access-Control-Expose-Headers");
    assert.equal(calls[3].value, "Mcp-Session-Id, WWW-Authenticate");
  });
});