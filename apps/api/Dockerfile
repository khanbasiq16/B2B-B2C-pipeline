# Build from the REPO ROOT (npm workspaces need the root manifests):
#   docker build -f apps/api/Dockerfile -t leadgen-api .
FROM node:20-slim AS base
WORKDIR /app

# Playwright's Chromium (used only as a fallback render for JS-shell sites)
# needs these shared libraries present at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 \
    libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 \
    libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 \
    libxext6 libxfixes3 libxkbcommon0 libxrandr2 wget \
  && rm -rf /var/lib/apt/lists/*

# ---- dependencies -------------------------------------------------------
FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
RUN npm ci --ignore-scripts

# ---- build --------------------------------------------------------------
FROM deps AS build
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
RUN npm run build -w packages/shared \
 && npm run build -w apps/api

# ---- runtime ------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY apps/api/package.json ./apps/api/

RUN npx playwright install chromium || echo "Chromium install skipped; qualifier falls back to plain HTTP fetch"

COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/src/db/migrations ./apps/api/src/db/migrations

WORKDIR /app/apps/api
EXPOSE 4000

# Override with ["node","dist/worker.js"] to run this same image as a worker.
CMD ["node", "dist/server.js"]
