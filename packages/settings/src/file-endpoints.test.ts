import { describe, expect, it } from 'vitest';
import { CATALOG, valueSchema } from './catalog.ts';
import { antivirusEndpointSchema, fileStorageSchema } from './file-endpoints.ts';

const store = {
  endpoint: 'http://seaweedfs:8333',
  bucket: 'lavin',
  access_key: 'lavin',
  secret_key_secret: 'files.s3_secret_key',
};

describe('file endpoint settings (T-349)', () => {
  it('accepts a store and fills the optional public URL', () => {
    expect(fileStorageSchema.parse(store)).toEqual({ ...store, public_url: null });
  });

  it('refuses credentials in the URL, other schemes, bad buckets and inline secrets', () => {
    const bad = [
      { ...store, endpoint: 'http://key:secret@seaweedfs:8333' },
      { ...store, endpoint: 'ftp://seaweedfs' },
      { ...store, bucket: 'A' },
      { ...store, secret_key_secret: 'plain secret value' },
      { ...store, secret_key: 'inline' },
    ];
    for (const value of bad) expect(fileStorageSchema.safeParse(value).success).toBe(false);
  });

  it('antivirus endpoint: host and port with the clamd default', () => {
    expect(antivirusEndpointSchema.parse({ host: 'clamav' })).toEqual({
      host: 'clamav',
      port: 3310,
    });
    expect(antivirusEndpointSchema.safeParse({ host: 'clam av', port: 3310 }).success).toBe(false);
    expect(antivirusEndpointSchema.safeParse({ host: 'clamav', port: 70000 }).success).toBe(false);
  });

  it('both are critical, global, tested and need admin.integrations.manage', () => {
    for (const key of ['files.storage', 'files.antivirus_endpoint']) {
      const definition = CATALOG.find((item) => item.key === key);
      expect(definition).toMatchObject({
        scope: 'global',
        sensitivity: 'critical',
        requiredPermission: 'admin.integrations.manage',
        testAction: expect.any(String),
      });
      // The catalog validates with the key's own schema, not plain JSON.
      if (definition) expect(valueSchema(definition).safeParse({ any: 1 }).success).toBe(false);
    }
  });
});
