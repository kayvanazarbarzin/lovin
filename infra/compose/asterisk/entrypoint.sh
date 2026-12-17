#!/bin/sh
# Writes the AMI accounts from the environment (Asterisk config files cannot read env vars),
# then runs Asterisk in the foreground. `sipp` mode keeps the container idle for `sipp` execs.
set -eu
if [ "${1:-}" = "sipp" ]; then exec sleep infinity; fi
: "${AMI_EVENTS_SECRET:?set AMI_EVENTS_SECRET}"
cat > /etc/asterisk/manager.conf <<CONF
[general]
enabled = yes
port = 5038
bindaddr = 0.0.0.0
timestampevents = yes

; Read-only event account (ADR-005 §CTI 3). \`write = reporting\` only allows status queries
; such as CoreShowChannels; no originate, redirect or hangup. \`user\` reads dialplan UserEvents
; (the post-call survey answer, T-521).
[lavin-events]
secret = ${AMI_EVENTS_SECRET}
deny = 0.0.0.0/0.0.0.0
permit = ${AMI_PERMIT:-0.0.0.0/0.0.0.0}
read = call,agent,cdr,reporting,user
write = reporting
CONF
# Call-control account (ADR-005 §CTI 3, T-216, T-520, T-532): only when a secret is given.
# `write = originate,agent,call` allows Originate, the queue member actions (QueueAdd, QueuePenalty,
# QueueRemove, QueuePause) and Redirect (the voice bot's hand-off, ADR-014 §4); it reads no events.
if [ -n "${AMI_CONTROL_SECRET:-}" ]; then
  cat >> /etc/asterisk/manager.conf <<CONF

[lavin-control]
secret = ${AMI_CONTROL_SECRET}
deny = 0.0.0.0/0.0.0.0
permit = ${AMI_PERMIT:-0.0.0.0/0.0.0.0}
read =
write = originate,agent,call
CONF
fi
exec asterisk -f -q
