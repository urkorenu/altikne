import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { handleApiRequest } from "./apiHandler.ts";
import { DB_PATH, getDb } from "./db.ts";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const DIST_DIR = path.resolve(process.cwd(), "dist");
const INGEST_PYTHON =
  process.env.INGEST_PYTHON ||
  path.resolve(process.cwd(), "jobs/ingest-prices/.venv/bin/python");
const INGEST_SCRIPT = path.resolve(process.cwd(), "jobs/ingest-prices/ingest.py");

let ingestChild: ChildProcess | null = null;

function triggerCatalogIngest(reason: string) {
  if (ingestChild) {
    return;
  }
  if (!fs.existsSync(INGEST_PYTHON) || !fs.existsSync(INGEST_SCRIPT)) {
    console.warn("[INGEST] skipped — Python venv or ingest.py not found");
    return;
  }
  console.log(`[INGEST] starting Israeli catalog sync (${reason})...`);
  const child = spawn(
    INGEST_PYTHON,
    [INGEST_SCRIPT, "--workers", "2", "--db", DB_PATH],
    { stdio: "inherit" },
  );
  ingestChild = child;
  child.on("exit", (code) => {
    ingestChild = null;
    console.log(`[INGEST] finished with exit code ${code}`);
  });
  child.on("error", (err) => {
    ingestChild = null;
    console.error("[INGEST] failed to start:", err.message);
  });
}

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
  const url = new URL(req.url ?? "/", "http://localhost");
  const reqPath = decodeURIComponent(url.pathname);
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

// Initialize DB at startup so schema is ready immediately.
const db = getDb();
const { count } = db.prepare("SELECT COUNT(*) AS count FROM products").get() as {
  count: number;
};

const server = http.createServer(async (req, res) => {
  // Fast zero-DB liveness endpoint for Fly.io / Render health checks.
  if (req.method === "GET" && (req.url === "/healthz" || req.url?.startsWith("/healthz?"))) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end('{"ok":true}');
    return;
  }
  const handled = await handleApiRequest(req, res);
  if (!handled) {
    serveStatic(req, res);
  }
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down cleanly...`);
  if (ingestChild) {
    ingestChild.kill("SIGTERM");
    ingestChild = null;
  }
  server.close(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

server.listen(PORT, HOST, () => {
  console.log(
    `Pantry server listening on http://${HOST}:${PORT} (DB: ${DB_PATH}, ${count.toLocaleString()} products)`,
  );
  if (process.env.AUTO_INGEST === "1") {
    if (count === 0) {
      triggerCatalogIngest("initial empty DB");
    }
    // Refresh Israeli supermarket catalog once every 24 hours.
    setInterval(() => triggerCatalogIngest("daily refresh"), 24 * 60 * 60 * 1000);
  }
});
