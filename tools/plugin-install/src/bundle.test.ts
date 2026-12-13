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
  type TestPublisher,
} from './test-bundle.ts';
import { createPublicKey } from 'node:crypto';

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

const verify = (dir: string, override: Partial<PluginLicensePolicy> = {}) =>
  verifyBundle(dir, { trustDir, policy: { ...policy, ...override } });

describe('verifyBundle', () => {
  it('accepts a signed bundle and reports the verifying key', async () => {
    const { dir, manifest } = await bundle();
    const verified = await verify(dir);
    expect(verified.manifest.id).toBe(manifest.id);
    expect(verified.publisherKey).toBe(keyFingerprint(createPublicKey(publisher.publicPem)));
    expect(verified.manifest.resources).toEqual({ cpus: 0.5, memory_mb: 256 });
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
});
