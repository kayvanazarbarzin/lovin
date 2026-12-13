// T-545 Done when (install half): an unsigned or altered bundle, a wrong image digest and a license
// off the allowlist are refused; a signed, consistent bundle passes and names the verifying key.
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUNDLE, verifyBundle } from './bundle.ts';
import type { PluginLicensePolicy } from './license.ts';
import { keyFingerprint } from './signature.ts';
import {
  testPublisher,
  testSbom,
  trustPublisher,
  writeBundle,
  writeLayout,
  type LayoutOptions,
  type TestPublisher,
} from './test-bundle.ts';
import { createPublicKey } from 'node:crypto';
import { readdir } from 'node:fs/promises';

const policy: PluginLicensePolicy = { allow: ['MIT', 'Apache-2.0'], devExceptions: [] };
let trustDir: string;
let publisher: TestPublisher;
const cleanup: string[] = [];

beforeEach(async () => {
  trustDir = await mkdtemp(join(tmpdir(), 'lavin-trust-'));
  cleanup.push(trustDir);
  publisher = testPublisher();
  await trustPublisher(trustDir, publisher);
});

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function bundle(spec: Partial<Parameters<typeof writeBundle>[0]> = {}) {
  const written = await writeBundle({ publisher, ...spec });
  cleanup.push(written.dir);
  return written;
}

async function verify(dir: string, override: Partial<PluginLicensePolicy> = {}) {
  const staging = await mkdtemp(join(tmpdir(), 'lavin-staging-'));
  cleanup.push(staging);
  return verifyBundle(dir, { trustDir, policy: { ...policy, ...override }, staging });
}

const sbomWith = (components: unknown[]) =>
  JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6', components });

const withLayout = (options: LayoutOptions) => ({
  image: async (layout: string) => (await writeLayout(layout, options)).manifestDigest,
});

describe('verifyBundle', () => {
  it('accepts a signed bundle and reports the verifying key', async () => {
    const { dir, manifest } = await bundle();
    const verified = await verify(dir);
    expect(verified.manifest.id).toBe(manifest.id);
    expect(verified.publisherKey).toBe(keyFingerprint(createPublicKey(publisher.publicPem)));
    expect(verified.manifest.resources).toEqual({ cpus: 0.5, memory_mb: 256 });
    const staged = await readdir(join(verified.image.staging, 'blobs', 'sha256'));
    expect(staged.sort()).toEqual(
      [verified.image.manifest.digest, verified.image.configDigest, ...verified.image.layers]
        .map((digest) => digest.slice('sha256:'.length))
        .sort(),
    );
  });

  it('accepts a cosign v2 base64 signature too', async () => {
    const { dir } = await bundle();
    const signed = JSON.parse(await readFile(join(dir, BUNDLE.signature), 'utf8'));
    await writeFile(join(dir, BUNDLE.signature), signed.messageSignature.signature);
    await expect(verify(dir)).resolves.toBeTruthy();
  });

  it('refuses an unsigned bundle', async () => {
    const { dir } = await bundle({ signed: false });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'UNSIGNED' });
  });

  it('refuses a manifest altered after signing', async () => {
    const { dir } = await bundle();
    await appendFile(join(dir, BUNDLE.manifest), ' ');
    await expect(verify(dir)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
  });

  it('refuses a bundle signed by a key nobody trusted', async () => {
    const { dir } = await bundle({ publisher: { ...testPublisher(), name: 'acme' } });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
  });

  it('refuses a publisher without trusted keys', async () => {
    const { dir } = await bundle({ publisher: testPublisher('other') });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'PUBLISHER_UNTRUSTED' });
  });

  it('refuses a signed digest that is not the bundled image', async () => {
    const { dir } = await bundle({ digest: `sha256:${'0'.repeat(64)}` });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'IMAGE_DIGEST_MISMATCH' });
  });

  it('refuses an image whose layer was changed', async () => {
    const { dir, layout } = await bundle();
    const hex = layout.layerDigest.slice('sha256:'.length);
    await writeFile(join(dir, BUNDLE.image, 'blobs', 'sha256', hex), 'swapped layer');
    await expect(verify(dir)).rejects.toMatchObject({ code: 'IMAGE_DIGEST_MISMATCH' });
  });

  it('refuses an SBOM other than the signed one', async () => {
    const { dir } = await bundle();
    await writeFile(join(dir, BUNDLE.sbom), testSbom('Apache-2.0'));
    await expect(verify(dir)).rejects.toMatchObject({ code: 'SBOM_MISMATCH' });
  });

  it('refuses a component license off the allowlist', async () => {
    const { dir } = await bundle({ sbom: testSbom('GPL-3.0-only') });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'LICENSE_NOT_ALLOWED' });
  });

  it('refuses a plugin license off the allowlist, even with a component exception', async () => {
    const { dir } = await bundle({ manifest: { license: 'AGPL-3.0-only' } });
    const pluginExceptions = [
      {
        plugin: 'acme.lead-sync',
        package: 'acme.lead-sync',
        license: 'AGPL-3.0-only',
        reason: 't',
      },
    ];
    await expect(verify(dir, { pluginExceptions })).rejects.toMatchObject({
      code: 'LICENSE_NOT_ALLOWED',
    });
  });

  it('accepts a component off the allowlist that LICENSE-DECISION excepts for this plugin', async () => {
    const { dir } = await bundle({ sbom: testSbom('GPL-2.0-only') });
    const exception = { package: 'left-pad', license: 'GPL-2.0-only', reason: 'reviewed' };
    const pluginExceptions = [{ plugin: 'acme.lead-sync', ...exception }];
    await expect(verify(dir, { pluginExceptions })).resolves.toBeTruthy();
    const other = [{ plugin: 'acme.other', ...exception }];
    await expect(verify(dir, { pluginExceptions: other })).rejects.toMatchObject({
      code: 'LICENSE_NOT_ALLOWED',
    });
  });

  it('refuses iam/admin permissions and an id outside the publisher', async () => {
    const { dir } = await bundle({ manifest: { permissions: ['iam.role.manage'] } });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
    const foreign = await bundle({ manifest: { id: 'other.lead-sync' } });
    await expect(verify(foreign.dir)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
  });

  it('refuses IP or single-label egress hosts', async () => {
    for (const host of ['10.0.0.5', 'postgres', 'localhost']) {
      const { dir } = await bundle({ manifest: { egress: [host] } });
      await expect(verify(dir)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' });
    }
  });

  it('refuses a cosign bundle whose message digest is not the manifest', async () => {
    const { dir } = await bundle();
    const signed = JSON.parse(await readFile(join(dir, BUNDLE.signature), 'utf8'));
    signed.messageSignature.messageDigest.digest = Buffer.alloc(32).toString('base64');
    await writeFile(join(dir, BUNDLE.signature), JSON.stringify(signed));
    await expect(verify(dir)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
  });

  it('refuses malformed or oversized unsigned files with a code, not a crash', async () => {
    const { dir } = await bundle();
    await writeFile(join(dir, BUNDLE.manifest), 'null');
    await expect(verify(dir)).rejects.toMatchObject({ name: 'PluginRefusedError' });
    await writeFile(join(dir, BUNDLE.manifest), ' '.repeat(300 * 1024));
    await expect(verify(dir)).rejects.toMatchObject({ code: 'BUNDLE_INCOMPLETE' });
  });

  it('refuses an SBOM that is not CycloneDX', async () => {
    const { dir } = await bundle({ sbom: JSON.stringify({ spdxVersion: 'SPDX-2.3' }) });
    await expect(verify(dir)).rejects.toMatchObject({ code: 'SBOM_MISMATCH' });
  });

  it('checks nested components, name-only licenses and grouped expressions', async () => {
    const nested = sbomWith([
      {
        name: 'parent',
        licenses: [{ license: { id: 'MIT' } }],
        components: [{ name: 'gpl-lib', licenses: [{ license: { id: 'GPL-3.0-only' } }] }],
      },
    ]);
    const named = sbomWith([
      {
        name: 'eula',
        licenses: [{ license: { id: 'MIT' } }, { license: { name: 'Proprietary EULA' } }],
      },
    ]);
    const grouped = sbomWith([
      { name: 'mixed', licenses: [{ expression: 'GPL-3.0-only AND (MIT OR Apache-2.0)' }] },
    ]);
    for (const sbom of [nested, named, grouped]) {
      const { dir } = await bundle({ sbom });
      await expect(verify(dir)).rejects.toMatchObject({ code: 'LICENSE_NOT_ALLOWED' });
    }
  });

  it('refuses a layer whose size is not the one the manifest gives', async () => {
    const { dir } = await bundle(withLayout({ layerSize: 3 }));
    await expect(verify(dir)).rejects.toMatchObject({ code: 'IMAGE_DIGEST_MISMATCH' });
  });

  it('refuses a signed digest that names an image index', async () => {
    const mediaType = 'application/vnd.oci.image.index.v1+json';
    const { dir } = await bundle(withLayout({ mediaType }));
    await expect(verify(dir)).rejects.toMatchObject({ code: 'IMAGE_DIGEST_MISMATCH' });
  });

  it('refuses an image that declares VOLUME paths', async () => {
    const config = { architecture: 'amd64', os: 'linux', config: { Volumes: { '/data': {} } } };
    const { dir } = await bundle(withLayout({ config }));
    await expect(verify(dir)).rejects.toMatchObject({ code: 'IMAGE_NOT_ALLOWED' });
  });
});
