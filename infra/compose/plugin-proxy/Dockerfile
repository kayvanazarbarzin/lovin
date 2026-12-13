# Egress proxy of one plugin (T-545, ADR-012 §5; owner 2026-12-13: Squid, GPL-2.0-or-later, run as
# a separate program, no link). Debian's squid package on the pinned base image used elsewhere; the
# package version resolves at build time. squid.conf is generated per plugin by pnpm plugin:install
# and mounted read-only; no cache, logs to stdout/stderr, runs as the `proxy` user in the foreground.
FROM debian:trixie-20261104-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2
RUN apt-get update \
 && apt-get install -y --no-install-recommends squid \
 && rm -rf /var/lib/apt/lists/* /etc/squid/conf.d
USER proxy
EXPOSE 3128
ENTRYPOINT ["squid", "-N", "-f", "/etc/squid/squid.conf"]
