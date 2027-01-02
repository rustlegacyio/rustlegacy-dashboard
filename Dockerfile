# Rust Legacy Ops dashboard. Build context: dashboard/ (Dokploy build path "dashboard/").
# No secret is baked in: INGEST_TOKEN comes from the environment at runtime.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# better-sqlite3 ships prebuilt binaries (linux x64 and arm64, glibc) and its package.json says
# "gypfile": false, yet npm would still run `node-gyp rebuild` (binding.gyp present, no compiler
# in the image). --ignore-scripts skips that; no other dependency needs an install script.
RUN npm ci --ignore-scripts

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# next build (output: standalone), then the postbuild step copies .next/static next to server.js.
RUN npm run build
# better-sqlite3 in the image (see runtime): only what it loads on Debian, x64 or arm64, not its C sources nor the other binaries.
RUN rm -rf .next/standalone/node_modules/better-sqlite3 \
  && cd node_modules/better-sqlite3 \
  && rm -rf build deps src binding.gyp prebuilds/darwin-* prebuilds/linuxmusl-* prebuilds/win32-*

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATA_DIR=/data
WORKDIR /app
# /data is the SQLite volume, owned by the unprivileged "node" user (uid 1000) that ships with the image.
RUN mkdir -p /data && chown node:node /data
COPY --from=build --chown=node:node /app/.next/standalone ./
# Standalone tracing keeps only some of the prebuilt binaries of better-sqlite3 (none for arm64):
# take the whole package so the native module loads on whatever architecture the image is built for.
COPY --from=build --chown=node:node /app/node_modules/better-sqlite3 ./node_modules/better-sqlite3
# Run by hand with docker exec (README, "Players' data"); Node strips the types itself.
COPY --from=build --chown=node:node /app/scripts/erase-player.ts ./scripts/erase-player.ts
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
