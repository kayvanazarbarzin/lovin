// Loads the staged, verified image into Docker as `lavin-plugin/<slug>:<version>`. Docker gets only
// the staging folder: the checked blobs and an index.json / manifest.json that name just the signed
// manifest under that tag. Afterwards the tag must resolve to the manifest digest (containerd image
// store) or the config digest (classic store); otherwise the tag is removed again.
import { execFile, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { VerifiedImage } from './image.ts';

const run = promisify(execFile);
/**
 * Before 26.0 the embedded DNS of `internal` networks forwarded lookups out (CVE-2024-29018);
 * 28.0 has the isolated gateway mode that keeps the Docker host off a plugin's network (T-549).
 */
export const MIN_DOCKER_ENGINE = 28;

export async function requireDockerEngine() {
  const { stdout } = await run('docker', ['version', '--format', '{{.Server.Version}}']);
  const version = stdout.trim();
  if (!(Number.parseInt(version.split('.')[0] ?? '', 10) >= MIN_DOCKER_ENGINE))
    throw new Error(`Docker Engine ${MIN_DOCKER_ENGINE}.0 or newer is required (found ${version})`);
}

function exited(child: ReturnType<typeof spawn>, name: string) {
  return new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${name} exited with ${code}`)),
    );
  });
}

/** Streams `tar -c -C <dir> <files>` into `docker load`. */
async function load(dir: string, files: string[]) {
  const tar = spawn('tar', ['-c', '-f', '-', '-C', dir, ...files], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const docker = spawn('docker', ['load', '--quiet'], { stdio: ['pipe', 'ignore', 'inherit'] });
  if (!tar.stdout || !docker.stdin) throw new Error('docker load: no pipe');
  tar.stdout.pipe(docker.stdin);
  await Promise.all([exited(tar, 'tar'), exited(docker, 'docker load')]);
}

async function imageId(reference: string) {
  const inspect = ['image', 'inspect', '--format', '{{.Id}}', reference];
  const { stdout } = await run('docker', inspect).catch(() => ({ stdout: '' }));
  return stdout.trim() || null;
}

const blob = (digest: string) => `blobs/sha256/${digest.slice('sha256:'.length)}`;

export async function loadVerifiedImage(input: { image: VerifiedImage; tag: string }) {
  const { image, tag } = input;
  // containerd keeps the fully qualified name; Docker looks `lavin-plugin/…` up as docker.io/….
  const annotations = {
    'io.containerd.image.name': `docker.io/${tag}`,
    'org.opencontainers.image.ref.name': tag.slice(tag.lastIndexOf(':') + 1),
  };
  const index = { schemaVersion: 2, manifests: [{ ...image.manifest, annotations }] };
  // The classic image store reads Docker's own manifest.json (config, then layers in order).
  const legacy = [
    { Config: blob(image.configDigest), RepoTags: [tag], Layers: image.layers.map(blob) },
  ];
  await writeFile(join(image.staging, 'index.json'), JSON.stringify(index));
  await writeFile(join(image.staging, 'manifest.json'), JSON.stringify(legacy));
  await writeFile(join(image.staging, 'oci-layout'), '{"imageLayoutVersion":"1.0.0"}');
  const digests = new Set([image.manifest.digest, image.configDigest, ...image.layers]);
  await load(image.staging, [
    'index.json',
    'manifest.json',
    'oci-layout',
    ...[...digests].map(blob),
  ]);
  const id = await imageId(tag);
  if (id === image.manifest.digest || id === image.configDigest) return tag;
  await run('docker', ['image', 'rm', '--force', tag]).catch(() => undefined);
  throw new Error('the loaded image does not carry the signed digest; its tag was removed');
}
