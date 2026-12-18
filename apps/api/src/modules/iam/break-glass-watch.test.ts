// T-563: a Keycloak sign-in event of the break-glass account becomes one audit row of codes, the
// time and the address (the audit module's redaction test keeps those fields readable), and a run
// starts at the newest recorded event or a day back.
import { describe, expect, it } from 'vitest';
import { BREAK_GLASS_SIGN_IN, signInAudit, signInStart } from './break-glass-watch.ts';

const TENANT = '00000000-0000-4000-8000-000000000001';
const DAY_MS = 24 * 3_600_000;

describe('break-glass sign-in audit row', () => {
  it('records a sign-in as success with its client, time and address', () => {
    const row = signInAudit(TENANT, {
      id: 'b1f0c6c2-6a53-4f8e-9a51-2a3c1f4d9e10',
      time: 1_766_000_000_000,
      type: 'LOGIN',
      clientId: 'lavin-web',
      ipAddress: '10.20.30.40',
    });
    expect(row).toMatchObject({
      tenant_id: TENANT,
      actor_type: 'system',
      actor_id: 'break-glass-watch',
      action: BREAK_GLASS_SIGN_IN,
      entity_type: 'keycloak_event',
      entity_id: 'b1f0c6c2-6a53-4f8e-9a51-2a3c1f4d9e10',
      outcome: 'success',
      changes: {
        event_type: 'login',
        client_id: 'lavin-web',
        keycloak_error: null,
        event_time: 1_766_000_000_000,
        sign_in_ip: '10.20.30.40',
      },
    });
  });

  it('records a failed sign-in as error with Keycloak’s error code', () => {
    const row = signInAudit(TENANT, {
      id: 'e2',
      time: 1_766_000_000_500,
      type: 'LOGIN_ERROR',
      error: 'invalid_user_credentials',
    });
    expect(row.outcome).toBe('error');
    expect(row.changes).toEqual({
      event_type: 'login_error',
      client_id: null,
      keycloak_error: 'invalid_user_credentials',
      event_time: 1_766_000_000_500,
      sign_in_ip: null,
    });
  });
});

describe('where a run starts', () => {
  it('starts at the newest recorded event', () => {
    expect(signInStart(1_000, 5 * DAY_MS)).toBe(1_000);
  });

  it('starts a day back before the first recorded event', () => {
    expect(signInStart(null, 5 * DAY_MS)).toBe(4 * DAY_MS);
  });
});
