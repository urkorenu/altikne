import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { closeDb, getDb } from "./db.ts";
import { handleRequest } from "./handler.ts";
import { applySecurityHeaders, logEvent } from "./security.ts";

/**
 * Local production-like server (`npm run build && npm start`): serves dist/ plus the API.
 * Production on Vercel does not use this file — see api/index.ts and vercel.json.
 */
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DIST_DIR = path.resolve(process.cwd(), "dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  applySecurityHeaders(req, res);
  const url = new URL(req.url ?? "/", "http://localhost");
  let reqPath: string;
  try {
    reqPath = decodeURIComponent(url.pathname);
  } catch {
    res.statusCode = 400;
    res.end("Bad request");
    return;
  }

  const safePath = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
  let filePath = path.join(DIST_DIR, safePath === "/" ? "index.html" : safePath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, "index.html");
  }

  if (!fs.existsSync(filePath)) {
    res.statusCode = 404;
    res.end("Not found — run `npm run build` first.");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
  if (reqPath.startsWith("/assets/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("Cache-Control", "no-cache");
  }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const handled = await handleRequest(req, res);
  if (!handled) {
    serveStatic(req, res);
  }
});

function shutdown(signal: string) {
  logEvent("info", "server_shutdown", { signal });
  server.close(() => {
    void closeDb().then(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const { count } = (await getDb().prepare("SELECT COUNT(*) AS count FROM products").get()) as {
  count: number;
};

server.listen(PORT, HOST, () => {
  logEvent("info", "server_listening", {
    host: HOST,
    port: PORT,
    database: process.env.DATABASE_URL ? "postgres" : "pglite",
    products: count,
    env: process.env.NODE_ENV ?? "development",
  });
});
