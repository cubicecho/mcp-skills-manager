# syntax=docker/dockerfile:1

# ── Stage 1: build ────────────────────────────────────────────────────────────
# Full node image (matches engines >=26); builds shared/server/app workspaces.
FROM node:26-slim AS builder

WORKDIR /app

# Copy workspace manifests first so the dependency layer caches independently
# of source changes.
COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY app/package.json ./app/

RUN npm ci

# Copy the rest of the source (.dockerignore excludes node_modules, data, dist, .git)
COPY . .

# shared typecheck → server tsc (server/dist) → app vite build (app/dist)
RUN npm run build

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
# The server serves skills from its database; it installs nothing
# at runtime. The one child process it spawns is `git`, to sync a skill linked to
# a folder in a git repo — so the slim node image gets git, CA certificates for
# https remotes and an ssh client for SSH ones.
FROM node:26-slim
LABEL org.opencontainers.image.source=https://github.com/cubicecho/mcp-skills-manager

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates openssh-client \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Workspace manifests + production dependencies. `npm ci --omit=dev` also
# creates the node_modules/@mcp-skills/shared → ../../shared workspace symlink
# that the server needs at runtime (see below).
COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY app/package.json ./app/

# Optional ones too: vitest and vite are optional peers of @cubicecho/server-kit.
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

# NOTE: @mcp-skills/shared is a source-only TS package — its package.json
# exports point at ./src/index.ts, and server's tsc build compiles only
# server/src, leaving `import ... from '@mcp-skills/shared'` in server/dist as
# a bare specifier. At runtime Node resolves it through the workspace symlink
# to /app/shared/src/index.ts (outside node_modules after realpath), which
# Node >=23.6 (and thus 26) type-strips natively — so `node server/dist/index.js`
# works with no flags as long as shared/ source is present.
COPY shared ./shared

COPY --from=builder /app/server/dist ./server/dist
# The migrations, applied on boot.
COPY server/drizzle ./server/drizzle
COPY --from=builder /app/app/dist ./app/dist

ENV NODE_ENV=production
# Everything is in the database DATABASE_URL names. /data holds the embedded PGlite
# database when DATABASE_URL=local — the one disk a local-network run uses — and is
# a place exports and imports land.
ENV DATA_DIR=/data

# Given to `node` before VOLUME: Docker seeds a new named volume from it, owner included.
RUN mkdir -p /data && chown node:node /data

VOLUME /data

EXPOSE 3000

USER node

# 503 when Postgres does not answer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e 'fetch("http://localhost:" + (process.env.PORT || 3000) + "/healthz").then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'

CMD ["node", "server/dist/index.js"]
