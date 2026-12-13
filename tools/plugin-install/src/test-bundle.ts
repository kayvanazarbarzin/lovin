// Test support: a plugin bundle in a temporary folder, signed like `cosign sign-blob --bundle`
// (ECDSA P-256, SHA-256, sigstore bundle v0.3), with a small OCI layout whose blobs hash correctly.
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUNDLE } from './bundle.ts';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export interface TestPublisher {
  name: string;
  privateKey: KeyObject;
  publicPem: string;
}

export function testPublisher(name = 'acme'): TestPublisher {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    name,
    privateKey,
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

export async function trustPublisher(trustDir: string, publisher: TestPublisher) {
  await mkdir(join(trustDir, publisher.name), { recursive: true });
  await writeFile(join(trustDir, publisher.name, 'key-1.pub'), publisher.publicPem);
}

export function cosignBundle(payload: Buffer, privateKey: KeyObject) {
  return JSON.stringify({
    mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
    verificationMaterial: { publicKey: { hint: '' } },
    messageSignature: {
      messageDigest: {
        algorithm: 'SHA2_256',
        digest: createHash('sha256').update(payload).digest('base64'),
      },
      signature: sign('sha256', payload, privateKey).toString('base64'),
    },
  });
}

async function blob(layout: string, content: Buffer | string) {
  await writeFile(join(layout, 'blobs', 'sha256', sha256(content)), content);
  return { digest: `sha256:${sha256(content)}`, size: Buffer.byteLength(content) };
}

export interface LayoutOptions {
  /** Image config JSON (default: linux/amd64, no volumes). */
  config?: object;
  /** Size written into the layer descriptor (default: the real size). */
  layerSize?: number;
  /** Media type of the signed document (default: OCI image manifest). */
  mediaType?: string;
}

/** An OCI layout with one layer; returns the manifest digest the plugin manifest must sign. */
export async function writeLayout(layout: string, options: LayoutOptions = {}) {
  await mkdir(join(layout, 'blobs', 'sha256'), { recursive: true });
  const layer = await blob(layout, Buffer.from('not really a tar layer'));
  const configJson = options.config ?? { architecture: 'amd64', os: 'linux' };
  const config = await blob(layout, JSON.stringify(configJson));
  const manifest = JSON.stringify({
    schemaVersion: 2,
    mediaType: options.mediaType ?? 'application/vnd.oci.image.manifest.v1+json',
    config: { mediaType: 'application/vnd.oci.image.config.v1+json', ...config },
    layers: [
      {
        mediaType: 'application/vnd.oci.image.layer.v1.tar',
        ...layer,
        size: options.layerSize ?? layer.size,
      },
    ],
  });
  const described = await blob(layout, manifest);
  const index = {
    schemaVersion: 2,
    manifests: [{ mediaType: 'application/vnd.oci.image.manifest.v1+json', ...described }],
  };
  await writeFile(join(layout, 'index.json'), JSON.stringify(index));
  return {
    manifestDigest: described.digest,
    configDigest: config.digest,
    layerDigest: layer.digest,
  };
}

export const testSbom = (license = 'MIT') =>
  JSON.stringify({
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    components: [{ name: 'left-pad', version: '1.3.0', licenses: [{ license: { id: license } }] }],
  });

export interface BundleSpec {
  publisher: TestPublisher;
  manifest?: Record<string, unknown>;
  sbom?: string;
  digest?: string;
  signed?: boolean;
  /** Writes the OCI layout into the folder; returns the manifest digest to sign. */
  image?: (layout: string) => Promise<string>;
}

export async function writeBundle(spec: BundleSpec) {
  const dir = await mkdtemp(join(tmpdir(), 'lavin-plugin-'));
  const layout = spec.image
    ? { manifestDigest: await spec.image(join(dir, BUNDLE.image)), layerDigest: '' }
    : await writeLayout(join(dir, BUNDLE.image));
  const sbom = spec.sbom ?? testSbom();
  await writeFile(join(dir, BUNDLE.sbom), sbom);
  const manifest = {
    schema: 1,
    id: `${spec.publisher.name}.lead-sync`,
    version: '1.0.0',
    name: 'Lead sync',
    publisher: spec.publisher.name,
    license: 'Apache-2.0',
    image: { digest: spec.digest ?? layout.manifestDigest },
    sbom: { sha256: sha256(sbom) },
    permissions: ['crm.lead.view'],
    egress: ['api.example.com'],
    ...spec.manifest,
  };
  const payload = Buffer.from(JSON.stringify(manifest, null, 2));
  await writeFile(join(dir, BUNDLE.manifest), payload);
  if (spec.signed !== false)
    await writeFile(join(dir, BUNDLE.signature), cosignBundle(payload, spec.publisher.privateKey));
  return { dir, layout, manifest, payload };
}
