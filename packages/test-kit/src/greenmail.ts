// GreenMail (Apache-2.0) as the test mail server for the email channel (T-112): one container with
// SMTP and IMAP, plain text (test setup ports 3025/3143). Mail to an unknown address creates that
// mailbox. Logins (SMTP AUTH and IMAP) are the full address with password `secret`.
import { GenericContainer, Wait } from 'testcontainers';
import { freePort } from './docker.ts';

export const GREENMAIL_IMAGE =
  'greenmail/standalone:2.1.15@sha256:309ba544ea482e5d4265d09921cdab07c8dad2cc4481d715c9b8ff5d3f0a149f';
export const GREENMAIL_PASSWORD = 'secret';

export interface StartedGreenMail {
  host: string;
  smtpPort: number;
  imapPort: number;
  stop(): Promise<void>;
}

/** `users` are full addresses; each gets the password {@link GREENMAIL_PASSWORD}. */
export async function startGreenMail(users: string[]): Promise<StartedGreenMail> {
  const logins = users.map((address) => address.replace('@', `:${GREENMAIL_PASSWORD}@`));
  const container = await new GenericContainer(GREENMAIL_IMAGE)
    .withEnvironment({
      GREENMAIL_OPTS: [
        '-Dgreenmail.setup.test.smtp',
        '-Dgreenmail.setup.test.imap',
        '-Dgreenmail.hostname=0.0.0.0',
        `-Dgreenmail.users=${logins.join(',')}`,
        '-Dgreenmail.users.login=email',
      ].join(' '),
    })
    .withExposedPorts(
      { container: 3025, host: await freePort() },
      { container: 3143, host: await freePort() },
    )
    .withWaitStrategy(Wait.forLogMessage(/Starting GreenMail API server/))
    .start();
  return {
    host: container.getHost(),
    smtpPort: container.getMappedPort(3025),
    imapPort: container.getMappedPort(3143),
    async stop() {
      await container.stop();
    },
  };
}
