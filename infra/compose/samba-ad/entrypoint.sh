#!/bin/sh
# TEST ONLY. Provisions a synthetic AD domain on first start, then runs Samba.
# Samba creates a self-signed TLS CA on its first start; it is copied to /export-tls
# (when mounted) so Keycloak can trust LDAPS.
set -eu
: "${SAMBA_ADMIN_PASSWORD:?}" "${LDAP_BIND_PASSWORD:?}" "${TEST_USER_PASSWORD:?}"

if [ ! -f /var/lib/samba/private/sam.ldb ]; then
  samba-tool domain provision --server-role=dc --dns-backend=SAMBA_INTERNAL \
    --realm=LAVIN.TEST --domain=LAVIN --host-name=dc1 \
    --adminpass="$SAMBA_ADMIN_PASSWORD" --option="vfs objects = dfs_samba4 acl_xattr xattr_tdb"
  # Read-only bind account for Keycloak (any authenticated AD user can read users/groups).
  # `--` ends the options: a random password may start with '-', which samba-tool would otherwise
  # read as an option and fail.
  samba-tool user create svc-keycloak -- "$LDAP_BIND_PASSWORD"
  samba-tool user setexpiry svc-keycloak --noexpiry
  samba-tool group add lavin-sales
  samba-tool user create ad.sales1 \
    --given-name=Sara --surname=Test --mail-address=ad.sales1@lavin.test -- "$TEST_USER_PASSWORD"
  samba-tool user setexpiry ad.sales1 --noexpiry
  samba-tool group addmembers lavin-sales ad.sales1
fi

samba --foreground --no-process-group &
pid=$!
trap 'kill "$pid"' TERM INT
until [ -s /var/lib/samba/private/tls/ca.pem ]; do sleep 1; done
if [ -d /export-tls ]; then cp /var/lib/samba/private/tls/ca.pem /export-tls/samba-ad-ca.pem; fi
wait "$pid"
