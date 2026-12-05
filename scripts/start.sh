#!/bin/sh
set -eu

DATA_DIR="${DATA_DIR:-/data}"
DB_PATH="${DATA_DIR}/pantry.db"

mkdir -p "${DATA_DIR}"

# Ensure files on pre-existing volumes (e.g. upgraded from root deploys) are writable by app user,
# then drop privileges to non-root app (uid 1001) before starting Litestream / Node.
if [ "$(id -u)" = "0" ] && id -u app >/dev/null 2>&1; then
  chown -R app:app "${DATA_DIR}"
  exec setpriv --reuid=1001 --regid=1001 --clear-groups "$0" "$@"
fi

if [ -n "${LITESTREAM_REPLICA_URL:-}" ] && command -v litestream >/dev/null 2>&1; then
  echo "[BOOT] Litestream enabled — restoring SQLite replica if needed..."
  litestream restore -if-db-not-exists -if-replica-exists -config /app/litestream.yml "${DB_PATH}"
  echo "[BOOT] Starting Node server under Litestream replication..."
  exec litestream replicate -config /app/litestream.yml -exec "node --experimental-strip-types server/index.ts"
else
  echo "[BOOT] Starting Node server (Litestream not configured)..."
  exec node --experimental-strip-types server/index.ts
fi
