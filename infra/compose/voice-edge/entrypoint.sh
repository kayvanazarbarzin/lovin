#!/bin/sh
# Writes the AMI accounts and the PBX trunk from the environment (Asterisk config files cannot read
# env vars), then runs Asterisk in the foreground. The dialplan reads VOICE_BOT_ADDRESS and
# PBX_FALLBACK_EXTENSION itself.
set -eu
: "${AMI_EVENTS_SECRET:?set AMI_EVENTS_SECRET}"
: "${AMI_CONTROL_SECRET:?set AMI_CONTROL_SECRET}"
: "${PBX_ADDRESS:?set PBX_ADDRESS (the PBX trunk, host or host:port)}"
: "${VOICE_BOT_ADDRESS:?set VOICE_BOT_ADDRESS (host:port of the bot AudioSocket)}"
case "${PBX_FALLBACK_EXTENSION:-}" in
  *[!0-9]*) echo 'PBX_FALLBACK_EXTENSION: digits only' >&2; exit 1 ;;
esac

# cti-gateway reads the calls on the events account and redirects a hand-off on the control account
# (ADR-005 §CTI 3); `write = call` allows the call actions (Redirect, Hangup, transfers), no Originate.
# Only cti-gateway may reach AMI: by default only from the container's gateway, where a connection
# to the port published on the host's loopback arrives, not from the bot's network.
gateway=$(ip route | awk '/^default/ { print $3; exit }')
permit="${AMI_PERMIT:-${gateway}/32}"
cat > /etc/asterisk/manager.conf <<CONF
[general]
enabled = yes
port = 5038
bindaddr = 0.0.0.0
timestampevents = yes

[lavin-events]
secret = ${AMI_EVENTS_SECRET}
deny = 0.0.0.0/0.0.0.0
permit = ${permit}
read = call,cdr,reporting
write = reporting

[lavin-control]
secret = ${AMI_CONTROL_SECRET}
deny = 0.0.0.0/0.0.0.0
permit = ${permit}
read =
write = call
CONF

# The PBX trunk is the only endpoint, matched by the PBX's address: a call from anywhere else is
# refused, so nobody else starts bot calls on the tenant's minutes. Behind Docker's NAT,
# VOICE_EDGE_ADDRESS is the address the PBX reaches; with no local_net every peer is outside, so it
# always goes into SIP and SDP.
external=''
if [ -n "${VOICE_EDGE_ADDRESS:-}" ]; then
  external="external_media_address = ${VOICE_EDGE_ADDRESS}
external_signaling_address = ${VOICE_EDGE_ADDRESS}"
fi
# With a port PJSIP skips the NAPTR/SRV lookups (RFC 3263), which can wait seconds for a DNS timeout
# before each hand-off's call back to the PBX.
case "${PBX_ADDRESS}" in
  *:*) pbx_contact="${PBX_ADDRESS}" ;;
  *) pbx_contact="${PBX_ADDRESS}:5060" ;;
esac
cat > /etc/asterisk/pjsip.conf <<CONF
[transport-udp]
type = transport
protocol = udp
bind = 0.0.0.0:5060
${external}

[pbx]
type = endpoint
context = from-pbx
identify_by = ip
aors = pbx
direct_media = no
disallow = all
allow = ulaw,alaw
dtmf_mode = rfc4733

[pbx]
type = aor
contact = sip:${pbx_contact}

[pbx]
type = identify
endpoint = pbx
match = ${PBX_ADDRESS%%:*}
CONF
exec asterisk -f -q
