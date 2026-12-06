import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "./apiHandler.ts";
import { applySecurityHeaders, logEvent } from "./security.ts";

/**
 * Request handler shared by the Vercel function (api/index.ts) and the local Node server
 * (server/index.ts). Static assets are served by the CDN on Vercel, so anything this
 * handler does not recognise is a 404.
 */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  // Fast zero-DB liveness endpoint.
  if (
    req.method === "GET" &&
    (req.url === "/healthz" || req.url?.startsWith("/healthz?"))
  ) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end('{"ok":true}');
    return true;
  }

  try {
    return await handleApiRequest(req, res);
  } catch (err) {
    logEvent("error", "unhandled_request_error", {
      message: err instanceof Error ? err.message : String(err),
    });
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end('{"error":"internal_error"}');
    }
    return true;
  }
}

export function notFound(req: IncomingMessage, res: ServerResponse): void {
  applySecurityHeaders(req, res);
  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end('{"error":"not_found"}');
}
