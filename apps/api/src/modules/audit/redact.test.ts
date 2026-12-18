// Audit redaction keeps a field only when it can hold no personal data or free text. T-563: the
// break-glass sign-in fields (Keycloak codes, event time, the address) stay readable.
import { describe, expect, it } from 'vitest';
import { redactChanges } from './redact.ts';

describe('break-glass sign-in fields (T-563)', () => {
  it('keeps Keycloak codes, the event time and an IPv4 or IPv6 address', () => {
    expect(
      redactChanges({
        event_type: 'login_error',
        client_id: 'lavin-web',
        keycloak_error: 'invalid_user_credentials',
        event_time: 1_766_000_000_500,
        sign_in_ip: '2001:db8::7',
      }),
    ).toEqual({
      event_type: 'login_error',
      client_id: 'lavin-web',
      keycloak_error: 'invalid_user_credentials',
      event_time: 1_766_000_000_500,
      sign_in_ip: '2001:db8::7',
    });
    expect(redactChanges({ sign_in_ip: '10.20.30.40' })).toEqual({ sign_in_ip: '10.20.30.40' });
    // Only this field: an address under any other name stays private.
    expect(redactChanges({ ip: '10.20.30.40' })).toEqual({ ip: '[REDACTED]' });
  });

  it('redacts values that are not codes or addresses', () => {
    expect(
      redactChanges({
        client_id: 'Some Client <script>',
        keycloak_error: 'Free text with a name',
        event_time: 'yesterday',
        sign_in_ip: 'not an address',
      }),
    ).toEqual({
      client_id: '[REDACTED]',
      keycloak_error: '[REDACTED]',
      event_time: '[REDACTED]',
      sign_in_ip: '[REDACTED]',
    });
  });
});
