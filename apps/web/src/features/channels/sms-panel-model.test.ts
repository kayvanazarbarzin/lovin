import { translator } from '@lavin/i18n';
import { SMS_PRESETS, smsHttpSchema } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { accountOutcomeMessage, createBody, updateBody } from './account-model.ts';

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.set(name, value);
  return data;
};
const template = JSON.stringify(SMS_PRESETS.smsir.template, null, 2);
const panel = { provider: 'sms_http', display_name: ' پنل ', sms_preset: 'smsir' };

describe('SMS panel accounts (T-531)', () => {
  it('sends the whole definition, without a mode: the template says how it receives', () => {
    const body = createBody(
      form({ ...panel, sms_template: template, api_key: ' k-1 ', line_number: ' 30001234 ' }),
    );
    expect(body).toEqual({
      provider: 'sms_http',
      display_name: 'پنل',
      credentials: {
        ...SMS_PRESETS.smsir.template,
        preset: 'smsir',
        secrets: { api_key: 'k-1' },
        line: '30001234',
      },
    });
    expect(smsHttpSchema.safeParse(body?.credentials).success).toBe(true);
  });

  it('refuses a definition without secrets or with a template that is not a JSON object', () => {
    const line = { ...panel, line_number: '30001234' };
    expect(createBody(form({ ...line, sms_template: template }))).toBeNull();
    for (const bad of ['', '{', '[1]', 'null'])
      expect(createBody(form({ ...line, sms_template: bad, api_key: 'k' }))).toBeNull();
  });

  it('an edit keeps the stored definition when secrets and line are empty, refuses a line alone', () => {
    const edit = { display_name: 'پنل', sms_template: template };
    expect(updateBody(form(edit), 'sms_http')).toEqual({ display_name: 'پنل' });
    expect(updateBody(form({ ...edit, line_number: '3000' }), 'sms_http')).toBeNull();
    const changed = updateBody(
      form({ ...edit, sms_preset: 'custom', api_key: 'k', line_number: '3000' }),
      'sms_http',
    );
    expect(changed).toMatchObject({ credentials: { preset: 'custom', line: '3000' } });
    expect(changed).not.toHaveProperty('mode');
  });

  it('every ready panel has a Persian name, and a refused URL is explained', () => {
    const t = translator('fa');
    for (const id of [...Object.keys(SMS_PRESETS), 'custom'])
      expect(t(`channels.admin.sms.preset.${id}` as never)).not.toContain('channels.');
    expect(accountOutcomeMessage({ ok: false, code: 'URL_NOT_ALLOWED' }, t)).toContain('https');
  });
});
