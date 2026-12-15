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
# Squid keeps only the last /etc/hosts line of a name, and Docker writes host-gateway's IPv6 line
# after its IPv4 one: host.docker.internal would be IPv6 only, which the plugin networks lack
# (ERR_CONNECT_FAIL on Docker Desktop and IPv6 hosts; T-549). squid.conf reads an IPv4-only copy.
ENTRYPOINT ["/bin/sh", "-c", "grep -v ':' /etc/hosts > /tmp/hosts && exec squid -N -f /etc/squid/squid.conf \"$@\"", "squid"]
