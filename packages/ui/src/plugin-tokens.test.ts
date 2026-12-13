// The tokens plugin authors bundle (docs/plugins/lavin-tokens.css, T-547) stay equal to Lavin's.
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const tokens = (css: string, block: RegExp) =>
  [...(block.exec(css)?.[1] ?? '').matchAll(/(--[\w-]+):\s*([^;]+);/gu)].map(
    ([, name, value]) => `${name}: ${value}`,
  );

describe('plugin tokens', () => {
  it('match the @theme tokens of packages/ui', async () => {
    const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');
    const lavin = tokens(await read('./styles.css'), /@theme\s*\{([^}]*)\}/u);
    const plugin = tokens(
      await read('../../../docs/plugins/lavin-tokens.css'),
      /:root\s*\{([^}]*)\}/u,
    );
    expect(lavin.length).toBeGreaterThan(10);
    expect(plugin).toEqual(lavin);
  });
});
