# Lavin backup agent (T-413, compose profile `backup`): pgBackRest (MIT) for PostgreSQL base backups
# and the WAL archive, restic (BSD-2) for the files, driven by services/backup-agent. Built on the
# database's own image, so it reads the data directory as the same `postgres` user (uid 999) with
# the same PostgreSQL version; Node is the version the other Lavin services run. Build from the repo
# root: docker build -f infra/compose/backup/Dockerfile .
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node

FROM node AS workspace
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /lavin
COPY . .
RUN pnpm install --frozen-lockfile --prod --filter "@lavin/backup-agent..." && pnpm store prune

FROM pgvector/pgvector:0.8.7-pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f
# pgBackRest from the PGDG repository the image already uses; restic from Debian.
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends pgbackrest restic \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o postgres -g postgres -m 0700 /var/lib/lavin-backup /backups
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=workspace /lavin /lavin
ENV NODE_ENV=production
USER postgres
WORKDIR /lavin
CMD ["node", "services/backup-agent/src/main.ts"]
