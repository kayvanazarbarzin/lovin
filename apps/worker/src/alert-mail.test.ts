import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Kek } from '@lavin/settings';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alertsHandler, renderAlertMail, type AlertPayload } from './alert-mail.ts';

const TOKEN = 'a'.repeat(40);
const firing: AlertPayload = {
  version: '4',
  status: 'firing',
  alerts: [
    {
      status: 'firing',
      labels: { alertname: 'LavinConsumerBacklog', severity: 'warning', consumer: 'crm-projector' },
      annotations: { summary: 'Consumer crm-projector has more than 500 events.' },
      startsAt: '2026-12-10T05:00:00.123456789Z',
    },
  ],
};

describe('alert mail text', () => {
  it('is Persian: rule title, status, Jalali start time, summary and labels', () => {
    const mail = renderAlertMail(firing);
    expect(mail.subject).toBe('هشدار لاوین (فعال): پردازش رویدادها عقب افتاده است — ۱ مورد');
    expect(mail.text).toContain('پردازش رویدادها عقب افتاده است (LavinConsumerBacklog)');
    expect(mail.text).toContain('وضعیت: فعال · شدت: warning');
    expect(mail.text).toMatch(/شروع: ۱۹ آذر ۱۴۰۵/u);
    expect(mail.text).toContain('برچسب‌ها: consumer=crm-projector');
  });
  it('keeps the rule name when the rule has no Persian title', () => {
    const alert = { status: 'resolved' as const, labels: { alertname: 'Other' }, annotations: {} };
    const resolved: AlertPayload = {
      version: '4',
      status: 'resolved',
      alerts: [{ ...alert, startsAt: '2026-12-10T05:00:00Z' }],
    };
    expect(renderAlertMail(resolved).subject).toBe('هشدار لاوین (برطرف شد): Other — ۱ مورد');
  });
});

describe('POST /alerts guard', () => {
  let url = '';
  const server = createServer((request, response) => {
    const deps = { pool: {} as pg.Pool, kek: {} as Kek, tenantId: 't', token: TOKEN };
    void alertsHandler({ ...deps, log: () => undefined })(request, response);
  });
  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/alerts`;
  });
  afterAll(() => server.close());
  const post = (authorization: string, body: string) =>
    fetch(url, { method: 'POST', headers: { authorization }, body });

  it('refuses a missing or wrong token before reading the body', async () => {
    expect((await post('', JSON.stringify(firing))).status).toBe(401);
    expect((await post(`Bearer ${'b'.repeat(40)}`, JSON.stringify(firing))).status).toBe(401);
  });
  it('refuses a body that is not an Alertmanager v4 notification', async () => {
    expect((await post(`Bearer ${TOKEN}`, '{"version":"3"}')).status).toBe(400);
    expect((await post(`Bearer ${TOKEN}`, 'not json')).status).toBe(400);
  });
});
