FROM node:22.24.0-bookworm-slim AS base
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends openssl ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
# Match the lockfile generator (older bundled npm resolves scoped overrides differently).
RUN npm install --global npm@11.20.0 --no-audit --no-fund
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN mkdir -p public/uploads \
    && DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build \
       SESSION_SECRET=build-only-placeholder-not-used-at-runtime \
       npm run build \
    && rm -rf .next/cache \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 PRIVATE_UPLOAD_DIR=/app/private-uploads
# Runtime commands use node directly. Do not ship global package managers' bundled tar copies.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/corepack
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
# Keep the pinned Prisma/tsx tools for deliberate schema and administrator setup.
# Startup never changes the database or creates accounts.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/scripts/create-admin.ts ./scripts/create-admin.ts
COPY --from=build --chown=node:node /app/scripts/migrate-documents.ts ./scripts/migrate-documents.ts
COPY --from=build --chown=node:node /app/scripts/check-storage.mjs ./scripts/check-storage.mjs
COPY --from=build --chown=node:node /app/scripts/sync-google-sheets.mjs ./scripts/sync-google-sheets.mjs
COPY --from=build --chown=node:node /app/src/lib ./src/lib
COPY --from=build --chown=node:node /app/next.config.mjs /app/tsconfig.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "node scripts/check-storage.mjs && exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port 3000"]
