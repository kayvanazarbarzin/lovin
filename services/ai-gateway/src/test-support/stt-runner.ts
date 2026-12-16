// The STT runner container for transcribe.integration.test.ts. `STT_ENGINE=gpu` (T-544) builds the
// GPU image and hands the container every GPU, for the benchmark on a host with the NVIDIA
// container toolkit; `STT_COMPUTE_TYPE` overrides its precision (default float16).
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { GenericContainer, Wait } from 'testcontainers';

export const STT_ENGINE = process.env['STT_ENGINE'] === 'gpu' ? 'gpu' : 'cpu';
export const STT_COMPUTE_TYPE =
  STT_ENGINE === 'gpu' ? (process.env['STT_COMPUTE_TYPE'] ?? 'float16') : 'int8';

/** Testcontainers has no GPU option: ask Docker for all GPUs, as `docker run --gpus all` does. */
class GpuContainer extends GenericContainer {
  constructor(image: string) {
    super(image);
    this.hostConfig.DeviceRequests = [{ Driver: '', Count: -1, Capabilities: [['gpu']] }];
  }
}

export async function startSttRunner(options: {
  repo: string;
  jobsDir: string;
  modelDir: string;
  model: string;
}) {
  const gpu = STT_ENGINE === 'gpu';
  const image = gpu ? 'lavin-stt-gpu:test' : 'lavin-stt:test';
  const builder = GenericContainer.fromDockerfile(join(options.repo, 'services/stt-service'));
  await (gpu ? builder.withBuildArgs({ STT_ENGINE: 'gpu' }) : builder).build(image, {
    deleteOnExit: false,
  });
  return (gpu ? new GpuContainer(image) : new GenericContainer(image))
    .withNetworkMode('none')
    .withUser('root')
    .withEnvironment({
      STT_MODEL_NAME: options.model,
      STT_THREADS: String(Math.min(8, availableParallelism())),
      ...(gpu ? { STT_DEVICE: 'cuda', STT_COMPUTE_TYPE } : {}),
    })
    .withBindMounts([
      { source: options.jobsDir, target: '/jobs' },
      { source: options.modelDir, target: '/model', mode: 'ro' },
    ])
    .withWaitStrategy(Wait.forLogMessage('stt.ready'))
    .withStartupTimeout(300_000)
    .start();
}
