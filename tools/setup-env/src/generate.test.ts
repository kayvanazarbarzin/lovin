import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateEnv, isHostName } from './generate.ts';

const template = readFileSync(new URL('../../../env.example', import.meta.url), 'utf8');
const valueOf = (content: string, name: string) =>
  new RegExp(`^${name}=(.*)$`, 'm').exec(content)?.[1];

describe('generateEnv', () => {
  it('fills every empty bootstrap secret with a distinct random value', () => {
    const { content, generated } = generateEnv(template, 'localhost');
    for (const name of [
      'POSTGRES_SUPERUSER_PASSWORD',
      'KEYCLOAK_WEB_CLIENT_SECRET',
      'S3_ACCESS_KEY',
    ])
      expect(generated).toContain(name);
    const values = generated.map((name) => valueOf(content, name) ?? '');
    expect(new Set(values).size).toBe(values.length);
    for (const value of values) expect(value).toMatch(/^[\w-]{32}$|^[0-9a-f-]{36}$/);
  });

  it('gives a new tenant id and a password compose requires even with AD off', () => {
    const { content, generated } = generateEnv(template, 'localhost');
    expect(valueOf(content, 'LAVIN_TENANT_ID')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    expect(generated).toContain('KEYCLOAK_LDAP_BIND_PASSWORD');
    expect(valueOf(content, 'KEYCLOAK_LDAP_ENABLED')).toBe('false');
  });

  it('leaves test fixtures, set values and optional settings alone', () => {
    const { content, generated } = generateEnv(template, 'localhost');
    expect(generated.some((name) => /_TEST_|^SAMBA_/.test(name))).toBe(false);
    expect(valueOf(content, 'CTI_TEST_AMI_SECRET')).toBe('');
    expect(valueOf(content, 'FLOWABLE_REST_USER')).toBe('lavin-facade');
    expect(valueOf(content, 'CLAMAV_HOST')).toBe('');
    expect(valueOf(content, 'OTEL_EXPORTER_OTLP_ENDPOINT')).toBe('');
  });

  it('puts the host into browser-facing URLs and the token issuer', () => {
    const { content } = generateEnv(template, 'crm.example.ir');
    expect(valueOf(content, 'LAVIN_WEB_URL')).toBe('http://crm.example.ir:3000');
    expect(valueOf(content, 'S3_PUBLIC_URL')).toBe('http://crm.example.ir:8333');
    expect(valueOf(content, 'JITSI_PUBLIC_URL')).toBe('http://crm.example.ir:8000');
    expect(valueOf(content, 'OIDC_ISSUER')).toBe('http://crm.example.ir:8080/realms/lavin');
    expect(valueOf(content, 'S3_ENDPOINT')).toBe('http://127.0.0.1:8333');
  });

  it('keeps the default issuer for localhost and swaps the copy instructions for a header', () => {
    const { content } = generateEnv(template, 'localhost');
    expect(valueOf(content, 'OIDC_ISSUER')).toBeUndefined();
    expect(content).toMatch(/^# Written once by: pnpm setup:env --host localhost\n/);
    expect(content).not.toContain('cp env.example');
  });

  it('refuses a host that is not a host name', () => {
    expect(() => generateEnv(template, 'evil.test/path')).toThrow(/invalid host name/);
    expect(isHostName('lavin-01.local')).toBe(true);
    expect(isHostName('10.0.0.5')).toBe(true);
    expect(isHostName('-bad')).toBe(false);
    expect(isHostName('a b')).toBe(false);
  });
});
