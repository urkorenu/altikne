import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { handleApiRequest } from "./apiHandler.ts";
import { closeDb, getDb, getDbPath } from "./db.ts";
import { applySecurityHeaders, logEvent } from "./security.ts";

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
    logEvent("warn", "ingest_skipped_missing_python");
    return;
  }
  logEvent("info", "ingest_started", { reason });
  const child = spawn(
    INGEST_PYTHON,
    [INGEST_SCRIPT, "--workers", "2", "--db", getDbPath()],
    { stdio: "inherit" },
  );
  ingestChild = child;
  child.on("exit", (code) => {
    ingestChild = null;
    logEvent("info", "ingest_finished", { code });
  });
  child.on("error", (err) => {
    ingestChild = null;
    logEvent("error", "ingest_failed", { message: err.message });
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

// Initialize DB at startup so schema & migrations are ready immediately.
const db = getDb();
const { count } = db.prepare("SELECT COUNT(*) AS count FROM products").get() as {
  count: number;
};

const server = http.createServer(async (req, res) => {
  // Fast zero-DB liveness endpoint for Fly.io / Render health checks.
  if (
    req.method === "GET" &&
    (req.url === "/healthz" || req.url?.startsWith("/healthz?"))
  ) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end('{"ok":true}');
    return;
  }

  // Canonical www -> apex redirect when APP_URL is configured (e.g. www.altikne.com -> https://altikne.com)
  const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, "");
  const reqHost = (req.headers.host ?? "").split(":")[0].toLowerCase();
  if (appUrl && reqHost.startsWith("www.")) {
    try {
      const canonicalHost = new URL(appUrl).hostname.toLowerCase();
      if (reqHost === `www.${canonicalHost}`) {
        res.statusCode = 301;
        res.setHeader("Location", `${appUrl}${req.url ?? "/"}`);
        res.end();
        return;
      }
    } catch {
      // ignore invalid APP_URL
    }
  }

  const handled = await handleApiRequest(req, res);
  if (!handled) {
    serveStatic(req, res);
  }
});

function shutdown(signal: string) {
  logEvent("info", "server_shutdown", { signal });
  if (ingestChild) {
    ingestChild.kill("SIGTERM");
    ingestChild = null;
  }
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

server.listen(PORT, HOST, () => {
  logEvent("info", "server_listening", {
    host: HOST,
    port: PORT,
    dbPath: getDbPath(),
    products: count,
    env: process.env.NODE_ENV ?? "development",
  });
  if (process.env.AUTO_INGEST === "1") {
    if (count === 0) {
      triggerCatalogIngest("initial empty DB");
    }
    // Refresh Israeli supermarket catalog once every 24 hours if process stays up.
    setInterval(
      () => triggerCatalogIngest("daily refresh"),
      24 * 60 * 60 * 1000,
    ).unref();
  }
});
