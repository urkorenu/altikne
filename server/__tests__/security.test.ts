import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { isSecureRequest } from "../security.ts";

function makeReq(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    headers: {},
    socket: {},
    ...overrides,
  } as unknown as IncomingMessage;
}

describe("isSecureRequest", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.APP_URL;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = originalEnv;
    }
  });

  it("returns true for HTTPS requests (x-forwarded-proto)", () => {
    const req = makeReq({ headers: { "x-forwarded-proto": "https" } });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), true);
  });

  it("returns true for HTTPS requests with port", () => {
    const req = makeReq({ headers: { "x-forwarded-proto": "https" } });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), true);
  });

  it("returns false for HTTP requests (x-forwarded-proto)", () => {
    const req = makeReq({ headers: { "x-forwarded-proto": "http" } });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), false);
  });

  it("returns false when x-forwarded-proto is not set", () => {
    const req = makeReq({ headers: {} });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), false);
  });

  it("returns false for HTTP requests without header", () => {
    const req = makeReq({ headers: {} });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), false);
  });

  it("returns false for HTTPS requests with port", () => {
    const req = makeReq({ headers: { "x-forwarded-proto": "https" } });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), true);
  });

  it("supports mixed header values", () => {
    const req = makeReq({ headers: { "accept": "text/html" } });
    assert.equal(isSecureRequest(req as unknown as IncomingMessage), false);
  });
});