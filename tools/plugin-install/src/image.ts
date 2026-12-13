// The bundle's `image/` folder is an OCI image layout (`docker save` output, extracted). Only the
// signed digest is trusted: its manifest, config and layers are copied into a private staging
// folder while they are hashed, and everything after that reads the copy. The bundle may sit on a
// share someone else can write, so a blob is never read twice from it.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { refuse } from './refusal.ts';

export interface Descriptor {
  mediaType: string;
  digest: string;
  size: number;
}

export interface VerifiedImage {
  /** Private copy of the checked blobs: the only folder handed to Docker. */
  staging: string;
  /** The signed image manifest, described from its own checked bytes. */
  manifest: Descriptor;
  configDigest: string;
  /** Layer digests in manifest order. */
  layers: string[];
}

interface Expected {
  digest: string;
  size?: number;
  /** Upper bound when the size is not known in advance. */
  limit?: number;
}

const MANIFEST_TYPES = new Set([
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
]);
const DIGEST = /^sha256:([0-9a-f]{64})$/;
/** Manifests and configs are small JSON documents; anything bigger is not one. */
const JSON_LIMIT = 4 * 1024 * 1024;

const mismatch = (detail: string) => refuse('IMAGE_DIGEST_MISMATCH', detail);

function meter(limit: number, hash: ReturnType<typeof createHash>) {
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > limit) return done(new Error('blob larger than expected'));
      hash.update(chunk);
      return done(null, chunk);
    },
  });
  return { counter, size: () => size };
}

/** Copies a blob into the staging folder while hashing it; its digest (and size) must match. */
async function stageBlob(layout: string, staging: string, expected: Expected) {
  const hex = DIGEST.exec(expected.digest)?.[1];
  if (!hex) return mismatch('a descriptor has no sha256 digest');
  const from = join(layout, 'blobs', 'sha256', hex);
  if (!(await stat(from).catch(() => null))?.isFile())
    return mismatch(`blob ${expected.digest} is missing`);
  const to = join(staging, 'blobs', 'sha256', hex);
  const hash = createHash('sha256');
  const counted = meter(Math.min(expected.size ?? Infinity, expected.limit ?? Infinity), hash);
  const copy = createWriteStream(to, { flags: 'wx', mode: 0o600 });
  await pipeline(createReadStream(from), counted.counter, copy).catch(() =>
    mismatch(`blob ${expected.digest} is unreadable or larger than expected`),
  );
  if (expected.size !== undefined && counted.size() !== expected.size)
    mismatch(`blob ${expected.digest} has the wrong size`);
  if (`sha256:${hash.digest('hex')}` !== expected.digest)
    mismatch(`blob ${expected.digest} does not match its digest`);
  return { path: to, size: counted.size() };
}

async function stagedJson(path: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (value !== null && typeof value === 'object') return value as Record<string, unknown>;
  } catch {
    // refused below
  }
  return mismatch('an image document is not a JSON object');
}

function descriptorOf(value: unknown): { digest: string; size: number } | null {
  const item = value as { digest?: unknown; size?: unknown } | null;
  if (typeof item?.digest !== 'string' || !Number.isSafeInteger(item.size)) return null;
  return (item.size as number) >= 0 ? { digest: item.digest, size: item.size as number } : null;
}

/** Writable anonymous volumes would escape the read-only root fs (ADR-012 §5). */
function refuseVolumes(config: Record<string, unknown>) {
  const volumes = (config.config as { Volumes?: unknown } | undefined)?.Volumes;
  if (volumes && typeof volumes === 'object' && Object.keys(volumes).length > 0)
    refuse('IMAGE_NOT_ALLOWED', 'the image declares VOLUME paths');
}

/** Checks and stages the image the manifest signed, down to every layer. */
export async function stageImage(layout: string, digest: string, staging: string) {
  await mkdir(join(staging, 'blobs', 'sha256'), { recursive: true });
  const signed = await stageBlob(layout, staging, { digest, limit: JSON_LIMIT });
  const manifest = await stagedJson(signed.path);
  const mediaType = typeof manifest.mediaType === 'string' ? manifest.mediaType : '';
  const config = descriptorOf(manifest.config);
  const layers = Array.isArray(manifest.layers) ? manifest.layers.map(descriptorOf) : [];
  if (!MANIFEST_TYPES.has(mediaType) || !config || layers.length === 0 || layers.includes(null))
    return mismatch('the signed digest must name a single image manifest');
  const configBlob = await stageBlob(layout, staging, { ...config, limit: JSON_LIMIT });
  refuseVolumes(await stagedJson(configBlob.path));
  const staged = new Set([digest, config.digest]);
  for (const layer of layers as { digest: string; size: number }[]) {
    if (staged.has(layer.digest)) continue;
    staged.add(layer.digest);
    await stageBlob(layout, staging, layer);
  }
  const image: VerifiedImage = {
    staging,
    manifest: { mediaType, digest, size: signed.size },
    configDigest: config.digest,
    layers: layers.map((layer) => layer?.digest ?? ''),
  };
  return image;
}
