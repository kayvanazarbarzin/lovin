# TEST ONLY: throwaway Samba AD DC for the `test-ad` compose profile and the Keycloak
# realm integration tests. Never part of a deployment. Own image instead of a
# third-party one: no maintained Samba AD image exists (DECISIONS.md, T-008).
FROM debian:trixie-20261104-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    samba samba-ad-dc samba-ad-provision \
  && rm -rf /var/lib/apt/lists/* /etc/samba/smb.conf

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh

EXPOSE 636
# start period: provisioning can take minutes on a busy CI runner; retries count only after it
HEALTHCHECK --interval=3s --timeout=3s --start-period=300s --retries=60 \
  CMD test -s /var/lib/samba/private/tls/ca.pem && bash -c 'exec 3<>/dev/tcp/127.0.0.1/636'
# Samba's AD DC runs as root (privileged LDAPS port 636, provisioning of the domain); test-only
# image (profile test-ad, test-kit), never shipped.
# nosemgrep: dockerfile.security.missing-user-entrypoint.missing-user-entrypoint
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
