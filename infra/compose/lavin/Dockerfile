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
