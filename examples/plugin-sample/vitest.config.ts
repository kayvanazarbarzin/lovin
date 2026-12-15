// One stack for both test files (T-549): the signed sample installed with pnpm plugin:install's
// code, its containers up, and a stand-in Lavin on the host. Files run one after the other so the
// sandbox probes never race the sample's own tests for the same containers.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { globalSetup: ['test/global-setup.ts'], fileParallelism: false },
});
