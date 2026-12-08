import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import { connectionBody, ctiOutcomeMessage, parseExtensions } from './connection-model.ts';

const t = translator('fa');

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

describe('PBX connection form', () => {
  it('builds a create body with both AMI accounts and split contexts', () => {
    const body = connectionBody(
      form({
        name: ' PBX-2 ',
        host: 'pbx.local',
        port: '5038',
        tls: 'on',
        inbound_contexts: 'from-trunk، from-pstn  ext',
        events_username: 'lavin-events',
        events_secret: 's1',
        control_username: 'lavin-control',
        control_secret: 's2',
      }),
    );
    expect(body).toEqual({
      name: 'PBX-2',
      host: 'pbx.local',
      port: 5038,
      tls: true,
      timezone: 'Asia/Tehran',
      inbound_contexts: ['from-trunk', 'from-pstn', 'ext'],
      outbound_context: 'from-internal',
      events_account: { username: 'lavin-events', secret: 's1' },
      control_account: { username: 'lavin-control', secret: 's2' },
    });
  });

  it('keeps the active accounts when secrets are empty and can remove the control account', () => {
    const kept = connectionBody(form({ name: 'A', host: 'h', port: '1', events_username: 'u' }));
    expect(kept).not.toHaveProperty('events_account');
    expect(kept).not.toHaveProperty('control_account');
    expect(kept.tls).toBe(false);
    const removed = connectionBody(form({ name: 'A', host: 'h', port: '1', remove_control: 'on' }));
    expect(removed).toHaveProperty('control_account', null);
  });

  it('parses extension lines and reports malformed ones', () => {
    const id = '0b7d3a52-4c55-4a39-9a43-3f0e3c1c2d11';
    expect(parseExtensions(`101 ${id}\n\n 102   ${id} \n103`)).toEqual({
      extensions: [
        { extension: '101', user_id: id },
        { extension: '102', user_id: id },
      ],
      bad: [4],
    });
  });

  it('explains a failed test without hiding that the active version stayed', () => {
    const message = ctiOutcomeMessage(
      {
        ok: false,
        code: 'TEST_FAILED',
        detail: 'Authentication failed',
        values: { version: 2 },
      },
      t,
    );
    expect(message).toContain('Authentication failed');
    expect(message).toContain('۲');
    expect(ctiOutcomeMessage({ ok: false, code: 'WHATEVER' }, t)).toBe(
      ctiOutcomeMessage({ ok: false, code: 'ERROR' }, t),
    );
  });
});
