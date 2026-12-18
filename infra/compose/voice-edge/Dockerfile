# Voice edge (T-561, ADR-014 §1): a small Asterisk between a PBX without AudioSocket (Grandstream
# UCM) and the voice bot. The PBX sends its bot extension over a SIP trunk; the edge streams the
# call to the bot over AudioSocket and, on a hand-off, dials the target back over the same trunk.
# Asterisk (GPL-2.0) runs as a separate program; no Lavin code links against it. 20.15 sends DTMF
# to AudioSocket (key 0 reaches the bot); owner 2026-12-18: Alpine 3.23 `asterisk-20.15.2-r1`.
FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
RUN apk add --no-cache asterisk=20.15.2-r1
COPY etc/ /etc/asterisk/
COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh \
  && mkdir -p /var/run/asterisk \
  && chown -R asterisk:asterisk \
    /etc/asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk /var/run/asterisk
# The entrypoint writes manager.conf and pjsip.conf; ports 5038/5060 need no root.
USER asterisk
EXPOSE 5038 5060/udp 10100-10199/udp
ENTRYPOINT ["/entrypoint.sh"]
