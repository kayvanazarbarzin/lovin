import { translator } from '@lavin/i18n';
import { describe, expect, it } from 'vitest';
import {
  connectionBody,
  ctiOutcomeMessage,
  formDriver,
  parseExtensions,
} from './connection-model.ts';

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
    expect(kept).toHaveProperty('tls', false);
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

describe('Grandstream UCM connections (T-530)', () => {
  it('sends the UCM driver with the AMI fields; an AMI form names no driver', () => {
    const fields = { name: 'UCM', host: 'ucm.local', port: '8089', tls: 'on' };
    const accounts = { events_username: 'lavinevents', events_secret: 's1' };
    expect(connectionBody(form({ driver: 'ucm', ...fields, ...accounts }))).toMatchObject({
      driver: 'grandstream_ucm',
      host: 'ucm.local',
      port: 8089,
      events_account: { username: 'lavinevents', secret: 's1' },
    });
    expect(connectionBody(form({ driver: 'ami', ...fields }))).not.toHaveProperty('driver');
  });

  it('maps a stored driver to the form choice', () => {
    expect(formDriver('grandstream_ucm')).toBe('ucm');
    expect(formDriver('plugin')).toBe('plugin');
    expect(formDriver('asterisk_ami')).toBe('ami');
    expect(formDriver(undefined)).toBe('ami');
  });
});

describe('plugin PBX connections (T-552)', () => {
  const EVENTS = 'e'.repeat(32);

  it('creates with the plugin, the events secret and no address', () => {
    const body = connectionBody(
      form({
        driver: 'plugin',
        plugin_id: 'acme.pbx',
        name: 'ابری',
        inbound_contexts: 'from-trunk',
        events_secret: EVENTS,
      }),
    );
    expect(body).toEqual({
      driver: 'plugin',
      plugin_id: 'acme.pbx',
      name: 'ابری',
      timezone: 'Asia/Tehran',
      inbound_contexts: ['from-trunk'],
      outbound_context: 'from-internal',
      events_secret: EVENTS,
    });
  });

  it('an edit keeps empty secrets and can remove the control secret', () => {
    const kept = connectionBody(form({ driver: 'plugin', name: 'ابری' }));
    expect(kept).not.toHaveProperty('events_secret');
    expect(kept).not.toHaveProperty('control_secret');
    expect(kept).not.toHaveProperty('plugin_id');
    const removed = connectionBody(form({ driver: 'plugin', name: 'ابری', remove_control: 'on' }));
    expect(removed).toHaveProperty('control_secret', null);
  });

  it('translates a failed plugin check and says the version stays pending', () => {
    const message = ctiOutcomeMessage(
      {
        ok: false,
        code: 'TEST_PENDING',
        detail: 'refused',
        check: 'plugin.health',
        values: { version: 1 },
      },
      t,
    );
    expect(message).toContain('در انتظار ماند');
    expect(message).toContain('امضای درخواست را نپذیرفت');
    expect(ctiOutcomeMessage({ ok: false, code: 'DRIVER_MISMATCH' }, t)).toBe(
      'نوع اتصال را در ویرایش نمی‌توان تغییر داد.',
    );
  });
});
