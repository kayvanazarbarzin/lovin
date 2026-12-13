// A plugin bundle is a folder: the signed manifest, its cosign signature, the image SBOM and the image
// as an OCI layout. Checks run cheapest first and the signature before anything the manifest says
// is believed; any failure refuses the whole bundle (ADR-012 §3, §6).
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { stageImage, type VerifiedImage } from './image.ts';
import { checkLicenses, type PluginLicensePolicy, type Sbom } from './license.ts';
import { manifestSchema, type PluginManifest } from './manifest.ts';
import { refuse, type RefusalCode } from './refusal.ts';
import { trustedKeys, verifySignature } from './signature.ts';

export const BUNDLE = {
  manifest: 'lavin-plugin.json',
  signature: 'lavin-plugin.sig',
  sbom: 'sbom.cdx.json',
  image: 'image',
} as const;

export interface VerifiedBundle {
  manifest: PluginManifest;
  /** Fingerprint of the trusted key that verified the signature. */
  publisherKey: string;
  image: VerifiedImage;
}

const KIB = 1024;
/** Upper bounds for the unsigned files, read before anything is trusted. */
const LIMITS = { manifest: 256 * KIB, signature: 64 * KIB, sbom: 64 * KIB * KIB };

async function readPart(dir: string, name: string, input: { code: RefusalCode; limit: number }) {
  const chunks: Buffer[] = [];
  try {
    const stream = createReadStream(join(dir, name), { end: input.limit });
    for await (const chunk of stream) chunks.push(chunk as Buffer);
  } catch {
    return refuse(input.code, `${name} is missing or unreadable`);
  }
  const bytes = Buffer.concat(chunks);
  return bytes.length > input.limit ? refuse(input.code, `${name} is too large`) : bytes;
}

function parse(bytes: Buffer, name: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return refuse('MANIFEST_INVALID', `${name} is not JSON`);
  }
}

function validManifest(draft: unknown) {
  const parsed = manifestSchema.safeParse(draft);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.slice(0, 5);
  return refuse(
    'MANIFEST_INVALID',
    issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
  );
}

/** `staging` receives a private copy of the checked image (image.ts); the caller removes it. */
export async function verifyBundle(
  dir: string,
  options: { trustDir: string; policy: PluginLicensePolicy; staging: string },
): Promise<VerifiedBundle> {
  const payload = await readPart(dir, BUNDLE.manifest, {
    code: 'BUNDLE_INCOMPLETE',
    limit: LIMITS.manifest,
  });
  const signature = await readPart(dir, BUNDLE.signature, {
    code: 'UNSIGNED',
    limit: LIMITS.signature,
  });
  const draft = parse(payload, BUNDLE.manifest);
  const claimed = (draft !== null && typeof draft === 'object' ? draft : {}) as {
    publisher?: unknown;
  };
  const publisher = typeof claimed.publisher === 'string' ? claimed.publisher : '';
  const keys = await trustedKeys(options.trustDir, publisher);
  const publisherKey = verifySignature(payload, signature.toString('utf8'), keys);
  const manifest = validManifest(draft);
  const sbomBytes = await readPart(dir, BUNDLE.sbom, {
    code: 'BUNDLE_INCOMPLETE',
    limit: LIMITS.sbom,
  });
  if (createHash('sha256').update(sbomBytes).digest('hex') !== manifest.sbom.sha256)
    refuse('SBOM_MISMATCH', 'the SBOM is not the one the manifest signed');
  const sbom = parse(sbomBytes, BUNDLE.sbom) as Sbom;
  const { policy } = options;
  checkLicenses({ pluginId: manifest.id, manifestLicense: manifest.license, sbom, policy });
  const layout = join(dir, BUNDLE.image);
  const image = await stageImage(layout, manifest.image.digest, options.staging);
  return { manifest, publisherKey, image };
}
