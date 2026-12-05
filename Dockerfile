# Stage 1: Build frontend PWA
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
COPY server ./server
RUN npm run build

# Stage 2: Production runtime (Node 22 + Python for Israeli PriceFull ingest + Litestream for SQLite backups)
FROM node:22-slim AS runtime
ARG TARGETARCH
ARG LITESTREAM_VERSION=0.3.13
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates curl \
  && curl -fsSL "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-v${LITESTREAM_VERSION}-linux-${TARGETARCH:-amd64}.tar.gz" \
     | tar -xz -C /usr/local/bin litestream \
  && apt-get purge -y --auto-remove curl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY --from=builder /app/dist ./dist
COPY server ./server
COPY litestream.yml ./litestream.yml
COPY scripts/start.sh ./scripts/start.sh
COPY jobs/ingest-prices/pyproject.toml jobs/ingest-prices/ingest.py ./jobs/ingest-prices/

RUN python3 -m venv /app/jobs/ingest-prices/.venv \
  && /app/jobs/ingest-prices/.venv/bin/pip install --no-cache-dir israeli-prices \
  && chmod +x /app/scripts/start.sh \
  && useradd -m -u 1001 app \
  && mkdir -p /data \
  && chown -R app:app /app /data

# Entrypoint fixes ownership on pre-existing volumes then drops privileges to non-root `app`.
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
ENV AUTO_INGEST=1
ENV TRIAL_DAYS=14

EXPOSE 3000

CMD ["/app/scripts/start.sh"]
