// GreenMail (Apache-2.0) as the test mail server for the email channel (T-112): one container with
// SMTP, IMAP and POP3 (T-354), plain text (test setup ports 3025/3143/3110). Mail to an unknown address creates that
// mailbox. Logins (SMTP AUTH and IMAP) are the full address with password `secret`. `inbox` reads a
// mailbox through GreenMail's REST API, so tests need no IMAP client.
import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';
import { freePort, startOnFreePorts } from './docker.ts';

export const GREENMAIL_IMAGE =
  'greenmail/standalone:2.1.15@sha256:309ba544ea482e5d4265d09921cdab07c8dad2cc4481d715c9b8ff5d3f0a149f';
export const GREENMAIL_PASSWORD = 'secret';

export interface StartedGreenMail {
  host: string;
  smtpPort: number;
  imapPort: number;
  pop3Port: number;
  /** Mails in the address's INBOX, oldest first; `subject` is decoded. */
  inbox(address: string): Promise<{ subject: string; mimeMessage: string }[]>;
  stop(): Promise<void>;
}

function startContainer(users: string[], options: GreenMailOptions) {
  // A new builder per attempt: withExposedPorts() adds to the bindings a builder already has.
  return startOnFreePorts(async () => {
    const logins = users.map((address) => address.replace('@', `:${GREENMAIL_PASSWORD}@`));
    let image = new GenericContainer(GREENMAIL_IMAGE);
    if (options.network)
      image = image.withNetwork(options.network).withNetworkAliases(options.alias ?? 'mail');
    return image
      .withEnvironment({
        GREENMAIL_OPTS: [
          '-Dgreenmail.setup.test.smtp',
          '-Dgreenmail.setup.test.imap',
          '-Dgreenmail.setup.test.pop3',
          '-Dgreenmail.hostname=0.0.0.0',
          `-Dgreenmail.users=${logins.join(',')}`,
          '-Dgreenmail.users.login=email',
        ].join(' '),
      })
      .withExposedPorts(
        { container: 3025, host: await freePort() },
        { container: 3143, host: await freePort() },
        { container: 3110, host: await freePort() },
        { container: 8080, host: await freePort() },
      )
      .withWaitStrategy(Wait.forLogMessage(/Starting GreenMail API server/))
      .start();
  });
}

interface GreenMailOptions {
  network?: StartedNetwork;
  alias?: string;
}

/**
 * `users` are full addresses; each gets the password {@link GREENMAIL_PASSWORD}. With `network`,
 * other containers on it reach SMTP at `<alias>:3025`.
 */
export async function startGreenMail(
  users: string[],
  options: GreenMailOptions = {},
): Promise<StartedGreenMail> {
  const container = await startContainer(users, options);
  return {
    host: container.getHost(),
    smtpPort: container.getMappedPort(3025),
    imapPort: container.getMappedPort(3143),
    pop3Port: container.getMappedPort(3110),
    async inbox(address) {
      const api = `http://${container.getHost()}:${container.getMappedPort(8080)}`;
      const response = await fetch(`${api}/api/user/${encodeURIComponent(address)}/messages/`);
      if (!response.ok) throw new Error(`GreenMail API: HTTP ${response.status}`);
      return (await response.json()) as { subject: string; mimeMessage: string }[];
    },
    async stop() {
      await container.stop();
    },
  };
}
