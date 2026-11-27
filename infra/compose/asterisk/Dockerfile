# TEST ONLY (profile cti, ADR-005 §CTI 8): Asterisk 20 + SIPp from Alpine packages. Asterisk (GPL-2.0)
# and SIPp (GPL-3.0) run as separate test containers; no Lavin code links against them.
FROM alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc
RUN apk add --no-cache asterisk=20.9.3-r1 sipp=3.7.3-r0
COPY etc/ /etc/asterisk/
COPY sipp/ /sipp/
COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh
EXPOSE 5038 5060/udp
ENTRYPOINT ["/entrypoint.sh"]
