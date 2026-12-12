// XSD validation of sitemap documents for the T-513 tests: a JDK container (the image the Flowable
// build already pins) runs the JDK's own schema validator over Lavin's sitemap and index schemas.
import { readFileSync } from 'node:fs';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';

const JDK =
  'azul/zulu-openjdk-alpine:21.0.13.0.3-jdk@sha256:edd34b20e158463f837151f378c41fd659c784da757c9c8b3310a4d48a1d0b26';
const file = (name: string) => readFileSync(new URL(`./sitemap/${name}`, import.meta.url), 'utf8');

export async function startValidator() {
  const container: StartedTestContainer = await new GenericContainer(JDK)
    .withCommand(['sleep', 'infinity'])
    .withCopyContentToContainer(
      ['sitemap.xsd', 'siteindex.xsd', 'Validate.java'].map((name) => ({
        content: file(name),
        target: `/work/${name}`,
      })),
    )
    .start();
  let count = 0;
  return {
    /** "valid", or the validator's complaint. */
    async validate(schema: 'sitemap' | 'siteindex', xml: string) {
      count += 1;
      const target = `/work/doc-${count}.xml`;
      await container.copyContentToContainer([{ content: xml, target }]);
      const result = await container.exec([
        'java',
        '/work/Validate.java',
        `/work/${schema}.xsd`,
        target,
      ]);
      return result.output.trim();
    },
    stop: () => container.stop(),
  };
}
