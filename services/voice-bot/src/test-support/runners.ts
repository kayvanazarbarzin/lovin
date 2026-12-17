// Test support for the PoC and the TTS round trip: the STT runner (services/stt-service, CPU or with
// `VOICE_BOT_ENGINE=gpu` the T-544 GPU image) and the TTS runner (services/tts-service), each with no
// network and a job directory shared with this process. Models: `pnpm stt:fetch-model` and
// `pnpm tts:fetch-voices`, or STT_MODEL_DIR and TTS_MODEL_DIR (CI's caches).
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { GenericContainer, Wait } from 'testcontainers';

export const ENGINE = process.env['VOICE_BOT_ENGINE'] === 'gpu' ? 'gpu' : 'cpu';
const modelDir = (repo: string, variable: string, folder: string) =>
  process.env[variable] ?? join(repo, 'infra/compose', folder);

/** Testcontainers has no GPU option: ask Docker for all GPUs, as `docker run --gpus all` does. */
class GpuContainer extends GenericContainer {
  constructor(image: string) {
    super(image);
    this.hostConfig.DeviceRequests = [{ Driver: '', Count: -1, Capabilities: [['gpu']] }];
  }
}

export async function startStt(options: { repo: string; jobsDir: string }) {
  const gpu = ENGINE === 'gpu';
  const image = gpu ? 'lavin-stt-gpu:test' : 'lavin-stt:test';
  const builder = GenericContainer.fromDockerfile(join(options.repo, 'services/stt-service'));
  await (gpu ? builder.withBuildArgs({ STT_ENGINE: 'gpu' }) : builder).build(image, { deleteOnExit: false });
  return (gpu ? new GpuContainer(image) : new GenericContainer(image))
    .withNetworkMode('none')
    .withUser('root')
    .withEnvironment({
      STT_MODEL_NAME: 'faster-whisper-large-v3-turbo-persian-int8@a965a9c',
      STT_THREADS: String(Math.min(8, availableParallelism())),
      STT_POLL_SECONDS: '0.02',
      ...(gpu ? { STT_DEVICE: 'cuda', STT_COMPUTE_TYPE: 'int8_float16' } : {}),
    })
    .withBindMounts([
      { source: options.jobsDir, target: '/jobs' },
      { source: modelDir(options.repo, 'STT_MODEL_DIR', 'stt-models'), target: '/model', mode: 'ro' },
    ])
    .withWaitStrategy(Wait.forLogMessage('stt.ready'))
    .withStartupTimeout(300_000)
    .start();
}

export async function startTts(options: { repo: string; jobsDir: string }) {
  const builder = GenericContainer.fromDockerfile(join(options.repo, 'services/tts-service'));
  await builder.build('lavin-tts:test', { deleteOnExit: false });
  return new GenericContainer('lavin-tts:test')
    .withNetworkMode('none')
    .withUser('root')
    .withEnvironment({ TTS_THREADS: '2' })
    .withBindMounts([
      { source: options.jobsDir, target: '/jobs' },
      { source: modelDir(options.repo, 'TTS_MODEL_DIR', 'tts-models'), target: '/model', mode: 'ro' },
    ])
    .withWaitStrategy(Wait.forLogMessage('tts.ready'))
    .withStartupTimeout(120_000)
    .start();
}
