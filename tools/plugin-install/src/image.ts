// The bundle's `image/` folder is an OCI image layout (`docker save` output, extracted). Every blob
// from `index.json` to the manifest the signed digest names, its config and its layers must exist
// and hash to its own digest, so the image Docker loads is the one the publisher signed.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { refuse } from './refusal.ts';

export interface Descriptor {
  mediaType?: string;
  digest: string;
  size?: number;
}

interface ImageManifest {
  mediaType?: string;
  config?: Descriptor;
  layers?: Descriptor[];
  manifests?: Descriptor[];
}

const INDEX_TYPES = new Set([
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
]);
const DIGEST = /^sha256:([0-9a-f]{64})$/;

const mismatch = (detail: string) => refuse('IMAGE_DIGEST_MISMATCH', detail);

async function fileSha256(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return 'sha256:' + hash.digest('hex');
}

/** The path of a blob whose content hashes to its descriptor's digest (and size, when given). */
async function verifiedBlob(layout: string, descriptor: Descriptor) {
  const hex = DIGEST.exec(descriptor.digest)?.[1];
  if (!hex) return mismatch('a descriptor has no sha256 digest');
  const path = join(layout, 'blobs', 'sha256', hex);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return mismatch(`blob ${descriptor.digest} is missing`);
  if (descriptor.size !== undefined && info.size !== descriptor.size)
    mismatch(`blob ${descriptor.digest} has the wrong size`);
  if ((await fileSha256(path)) !== descriptor.digest)
    mismatch(`blob ${descriptor.digest} does not match its digest`);
  return path;
}

async function jsonBlob(layout: string, descriptor: Descriptor): Promise<ImageManifest> {
  const path = await verifiedBlob(layout, descriptor);
  return JSON.parse(await readFile(path, 'utf8')) as ImageManifest;
}

/** The descriptor of `digest` in index.json, or one level down in an image index it lists. */
async function findManifest(layout: string, digest: string) {
  const index = JSON.parse(await readFile(join(layout, 'index.json'), 'utf8')) as ImageManifest;
  const top = index.manifests ?? [];
  const direct = top.find((entry) => entry.digest === digest);
  if (direct) return direct;
  for (const entry of top.filter((item) => INDEX_TYPES.has(item.mediaType ?? ''))) {
    const nested = (await jsonBlob(layout, entry)).manifests ?? [];
    const found = nested.find((item) => item.digest === digest);
    if (found) return found;
  }
  return mismatch('the signed image digest is not in the bundle');
}

export interface VerifiedImage {
  layout: string;
  /** The signed image manifest's descriptor. */
  manifest: Descriptor;
  configDigest: string;
  /** Every blob checked: manifest, config, layers. Only these are handed to Docker. */
  blobs: string[];
}

/** Checks the image the manifest signed, down to every layer. */
export async function verifyImage(layout: string, digest: string): Promise<VerifiedImage> {
  const descriptor = await findManifest(layout, digest);
  const manifest = await jsonBlob(layout, descriptor);
  if (INDEX_TYPES.has(manifest.mediaType ?? '') || !manifest.config || !manifest.layers)
    return mismatch('the signed digest must name a single image manifest');
  await verifiedBlob(layout, manifest.config);
  for (const layer of manifest.layers) await verifiedBlob(layout, layer);
  const blobs = [digest, manifest.config.digest, ...manifest.layers.map((layer) => layer.digest)];
  return { layout, manifest: descriptor, configDigest: manifest.config.digest, blobs };
}
