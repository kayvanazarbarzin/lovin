# Lavin's Node services as containers (T-333, T-411): api, worker, ai-gateway and eval-service from
# one workspace image.
# Node 22 runs the TypeScript sources directly (type stripping), so there is no build step. Build
# from the repo root: docker build -f infra/compose/lavin/Dockerfile --target api .
# Runtime configuration comes from the environment (compose); secrets are never baked in.
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS workspace
# curl: health probes and the AT-12 egress check (an external request must fail when offline).
RUN apk add --no-cache curl && corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /lavin
COPY . .
RUN pnpm install --frozen-lockfile \
      --filter "@lavin/api..." --filter "@lavin/worker..." --filter "@lavin/ai-gateway..." \
      --filter "@lavin/eval-service..." --filter "@lavin/db-migrate..." \
      --filter "@lavin/acceptance..." \
  && pnpm store prune
ENV NODE_ENV=production
USER node

FROM workspace AS api
EXPOSE 3001
CMD ["node", "apps/api/src/server.ts"]

FROM workspace AS worker
CMD ["node", "apps/worker/src/main.ts"]

FROM workspace AS ai-gateway
CMD ["node", "services/ai-gateway/src/main.ts"]

FROM workspace AS eval-service
CMD ["node", "services/eval-service/src/main.ts"]

# The voice bot (T-558, ADR-014 §2) on its own: only its source, @lavin/http, @lavin/i18n (its
# spoken sentences, T-560) and their runtime dependencies, none of the other Lavin code. It reaches
# the AI gateway, the core API, Keycloak's token endpoint and the TTS job directory, and listens for
# Asterisk's AudioSocket.
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS voice-bot
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /lavin
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# pnpm checks every patch the lockfile names, also those of packages this image does not install.
COPY patches patches
COPY packages/http packages/http
COPY packages/i18n packages/i18n
COPY services/voice-bot services/voice-bot
RUN pnpm install --frozen-lockfile --prod --filter "@lavin/voice-bot..." && pnpm store prune
ENV NODE_ENV=production
USER node
EXPOSE 9092
CMD ["node", "services/voice-bot/src/main.ts"]
