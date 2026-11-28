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

# Stage 2: Production runtime (Node 22 + Python for Israeli PriceFull ingest)
FROM node:22-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY --from=builder /app/dist ./dist
COPY server ./server
COPY jobs/ingest-prices/pyproject.toml jobs/ingest-prices/ingest.py ./jobs/ingest-prices/

RUN python3 -m venv /app/jobs/ingest-prices/.venv \
  && /app/jobs/ingest-prices/.venv/bin/pip install --no-cache-dir israeli-prices

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
ENV AUTO_INGEST=1

EXPOSE 3000

CMD ["node", "--experimental-strip-types", "server/index.ts"]

