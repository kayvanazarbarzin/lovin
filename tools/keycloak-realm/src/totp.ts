import { createHmac } from 'node:crypto';

const STEP_SECONDS = 30;

/**
 * RFC 6238 TOTP (HMAC-SHA1), as Keycloak's default OTP policy computes it. Keycloak keys the HMAC
 * with the raw bytes of its secret string, which is what its enrolment form posts as `totpSecret`.
 * `stepOffset` picks a neighbouring 30 s window (Keycloak accepts ±1 and refuses a reused code).
 */
export function totp(secret: string, atMs = Date.now(), stepOffset = 0, digits = 6): string {
  const counter = BigInt(Math.floor(atMs / 1000 / STEP_SECONDS) + stepOffset);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const hash = createHmac('sha1', Buffer.from(secret, 'utf8')).update(message).digest();
  const offset = (hash[hash.length - 1] ?? 0) & 0x0f;
  const binary = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}
