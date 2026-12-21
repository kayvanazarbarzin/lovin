// SeaweedFS (Apache-2.0) as the object store in tests (T-117): one `weed server` with the S3 API and
// one identity, same command as the compose service `seaweedfs`.
import { randomBytes } from 'node:crypto';
import { GenericContainer, Wait } from 'testcontainers';
import { freePort, startOnFreePorts } from './docker.ts';

export const SEAWEED_IMAGE =
  'chrislusf/seaweedfs:4.54@sha256:4b42c212543a0acd4c0e675215ecdcaf62a186ef98def76c7e12701871222d15';

/** Writes the S3 identity from S3_ACCESS_KEY / S3_SECRET_KEY, then starts master+volume+filer+S3. */
export const SEAWEED_COMMAND = [
  'printf \'{"identities":[{"name":"lavin","credentials":[{"accessKey":"%s","secretKey":"%s"}],',
  '"actions":["Admin","Read","Write","List","Tagging"]}]}\' "$S3_ACCESS_KEY" "$S3_SECRET_KEY"',
  '> /tmp/s3.json && exec weed server -dir=/data -ip.bind=0.0.0.0 -volume.max=0',
  '-master.volumeSizeLimitMB=1024 -s3 -s3.port=8333 -s3.config=/tmp/s3.json',
].join(' ');

export interface StartedSeaweed {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  stop(): Promise<void>;
}

export async function startSeaweed(): Promise<StartedSeaweed> {
  const accessKeyId = randomBytes(12).toString('hex');
  const secretAccessKey = randomBytes(24).toString('hex');
  const container = await startOnFreePorts(async () =>
    new GenericContainer(SEAWEED_IMAGE)
      .withEntrypoint(['sh', '-c'])
      .withCommand([SEAWEED_COMMAND])
      .withEnvironment({ S3_ACCESS_KEY: accessKeyId, S3_SECRET_KEY: secretAccessKey })
      .withExposedPorts({ container: 8333, host: await freePort() })
      // Unsigned requests answer 403 once the S3 gateway is up with its identities.
      .withWaitStrategy(Wait.forHttp('/', 8333).forStatusCode(403))
      .start(),
  );
  return {
    endpoint: `http://${container.getHost()}:${container.getMappedPort(8333)}`,
    accessKeyId,
    secretAccessKey,
    async stop() {
      await container.stop();
    },
  };
}
