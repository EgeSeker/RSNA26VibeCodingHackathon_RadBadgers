# ScanReady: one long-lived Node process that keeps all demo state in memory
# (CLAUDE.md §5). Run exactly ONE container of this image. Restarting it resets
# the demo to data/seed.json. Never run it on serverless or edge.
#
#   docker build -t scanready .
#   docker run --rm -p 3000:3000 scanready
#
# See docs/DEPLOY.md for env vars, hosting and the patient QR.

ARG NODE_VERSION=24

# ── 1. deps: every dependency, cached until package-lock.json changes ─────────
FROM node:${NODE_VERSION}-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── 2. build: compile the app, then drop dev dependencies ─────────────────────
FROM node:${NODE_VERSION}-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# NEXT_PUBLIC_* values are inlined into the bundle at build time, so the app
# name is a build arg:  docker build --build-arg NEXT_PUBLIC_APP_NAME=... .
ARG NEXT_PUBLIC_APP_NAME=ScanReady
ENV NEXT_PUBLIC_APP_NAME=${NEXT_PUBLIC_APP_NAME}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# public/ is empty in git, so it may be missing from the build context.
RUN mkdir -p public \
 && npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && rm -rf .next/cache

# ── 3. runtime: only what `next start` needs ──────────────────────────────────
FROM node:${NODE_VERSION}-slim AS runtime
WORKDIR /app
# AI_PROVIDER=mock: no network and no API key needed (rule 11). To use live AI,
# set AI_PROVIDER=anthropic and pass ANTHROPIC_API_KEY as a runtime secret.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    AI_PROVIDER=mock
COPY --from=build /app/package.json /app/next.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
# data/ is read at runtime from the working directory (data/ai-cache.json).
COPY --from=build /app/data ./data
COPY --from=build --chown=node:node /app/.next ./.next
# The node image ships an unprivileged "node" user.
USER node
EXPOSE 3000
# One process, no npm wrapper. `next start` reads $PORT; -H 0.0.0.0 makes it
# reachable from outside the container.
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0"]
