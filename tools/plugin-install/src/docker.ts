// Loads the verified image into Docker as `lavin-plugin/<slug>:<version>`. Docker gets a fresh
// OCI layout holding only the checked blobs and an index.json that lists just the signed manifest
// under that name, so the tag can only point at what the publisher signed. Afterwards the tag must
// resolve to the manifest digest (containerd image store) or the config digest (classic store).
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { VerifiedImage } from './image.ts';

const run = promisify(execFile);

export interface DockerImages {
  /** Streams `tar -c -C <dir> <files>` (dir/files pairs in order) into `docker load`. */
  load(parts: { dir: string; files: string[] }[]): Promise<void>;
  /** The image id `reference` names, or null when Docker has no such image. */
  imageId(reference: string): Promise<string | null>;
}

function exited(child: ReturnType<typeof spawn>, name: string) {
  return new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${name} exited with ${code}`)),
    );
  });
}

async function load(parts: { dir: string; files: string[] }[]) {
  const args = ['-c', '-f', '-', ...parts.flatMap((part) => ['-C', part.dir, ...part.files])];
  const tar = spawn('tar', args, { stdio: ['ignore', 'pipe', 'inherit'] });
  const docker = spawn('docker', ['load', '--quiet'], { stdio: ['pipe', 'ignore', 'inherit'] });
  if (!tar.stdout || !docker.stdin) throw new Error('docker load: no pipe');
  tar.stdout.pipe(docker.stdin);
  await Promise.all([exited(tar, 'tar'), exited(docker, 'docker load')]);
}

export const dockerImages: DockerImages = {
  load,
  async imageId(reference) {
    try {
      const { stdout } = await run('docker', [
        'image',
        'inspect',
        '--format',
        '{{.Id}}',
        reference,
      ]);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  },
};

export async function loadVerifiedImage(
  docker: DockerImages,
  input: { image: VerifiedImage; tag: string },
) {
  const { image, tag } = input;
  const staging = await mkdtemp(join(tmpdir(), 'lavin-plugin-load-'));
  try {
    // containerd keeps the fully qualified name; Docker looks `lavin-plugin/…` up as docker.io/….
    const annotations = {
      'io.containerd.image.name': `docker.io/${tag}`,
      'org.opencontainers.image.ref.name': tag.slice(tag.lastIndexOf(':') + 1),
    };
    const index = { schemaVersion: 2, manifests: [{ ...image.manifest, annotations }] };
    const blobs = image.blobs.map((digest) => `blobs/sha256/${digest.slice(7)}`);
    // The classic image store reads Docker's own manifest.json (config, then layers in order).
    const [, config = '', ...layers] = blobs;
    const legacy = [{ Config: config, RepoTags: [tag], Layers: layers }];
    await writeFile(join(staging, 'index.json'), JSON.stringify(index));
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(legacy));
    await writeFile(join(staging, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }));
    await docker.load([
      { dir: staging, files: ['index.json', 'manifest.json', 'oci-layout'] },
      { dir: image.layout, files: [...new Set(blobs)] },
    ]);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const id = await docker.imageId(tag);
  if (id !== image.manifest.digest && id !== image.configDigest)
    throw new Error('the loaded image does not carry the signed digest');
  return tag;
}
