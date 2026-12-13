// Offline check of the publisher's cosign signature over the manifest bytes (ADR-012 §3; owner
// 2026-12-13: Node's own crypto, no new package). Accepted: a cosign v3 bundle
// (`cosign sign-blob --key … --bundle`, `messageSignature`) or a cosign v2 base64 signature
// (`--output-signature`). Keys are the PEM public keys a security admin placed in
// `<trust dir>/<publisher>/*.pub`; one of them must verify the signature.
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PUBLISHER } from './manifest.ts';
import { refuse } from './refusal.ts';

interface SigstoreBundle {
  messageSignature?: {
    messageDigest?: { algorithm?: unknown; digest?: unknown };
    signature?: unknown;
  };
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest();

function bundleSignature(text: string, payload: Buffer): Buffer {
  let bundle: SigstoreBundle;
  try {
    bundle = JSON.parse(text) as SigstoreBundle;
  } catch {
    return refuse('SIGNATURE_INVALID', 'the signature file is not a cosign bundle');
  }
  const message = bundle.messageSignature;
  if (typeof message?.signature !== 'string')
    return refuse('SIGNATURE_INVALID', 'the bundle has no message signature');
  const digest = message.messageDigest;
  if (
    digest &&
    (digest.algorithm !== 'SHA2_256' || digest.digest !== sha256(payload).toString('base64'))
  )
    refuse('SIGNATURE_INVALID', 'the bundle signs other bytes than the manifest');
  return Buffer.from(message.signature, 'base64');
}

export function signatureBytes(text: string, payload: Buffer): Buffer {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return bundleSignature(trimmed, payload);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed))
    return refuse('SIGNATURE_INVALID', 'the signature is not base64');
  return Buffer.from(trimmed, 'base64');
}

/** `sha256:<hex>` of the key's SubjectPublicKeyInfo: what `conf.plugin.publisher_key` records. */
export function keyFingerprint(key: KeyObject): string {
  const der = key.export({ type: 'spki', format: 'der' });
  return 'sha256:' + createHash('sha256').update(der).digest('hex');
}

export async function trustedKeys(trustDir: string, publisher: string): Promise<KeyObject[]> {
  if (!PUBLISHER.test(publisher)) return [];
  const folder = join(trustDir, publisher);
  const names = await readdir(folder).catch(() => [] as string[]);
  const files = names.filter((name) => name.endsWith('.pub')).sort();
  return Promise.all(
    files.map(async (name) => createPublicKey(await readFile(join(folder, name)))),
  );
}

function verifies(key: KeyObject, payload: Buffer, signature: Buffer) {
  const algorithm = key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  try {
    return verify(algorithm, payload, key, signature);
  } catch {
    return false; // malformed signature bytes for this key type
  }
}

/** The fingerprint of the trusted key that verified `payload`; otherwise a refusal. */
export function verifySignature(payload: Buffer, signatureText: string, keys: KeyObject[]) {
  if (keys.length === 0) return refuse('PUBLISHER_UNTRUSTED', 'no trusted key for this publisher');
  const signature = signatureBytes(signatureText, payload);
  const key = keys.find((candidate) => verifies(candidate, payload, signature));
  if (!key) return refuse('SIGNATURE_INVALID', 'no trusted key verifies the manifest');
  return keyFingerprint(key);
}
