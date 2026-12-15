// Ready SMS panel templates (T-531), taken from each vendor's public REST documentation and official
// SDKs on 2026-12-16. A preset only fills the form: an account made from it becomes active after a
// passed connection test with the admin's own key and line, like any other definition.
import type { SmsHttpTemplate, SmsSecretName } from './sms-http.ts';

export interface SmsPreset {
  /** Secrets the admin must enter for this panel. */
  secrets: readonly SmsSecretName[];
  template: SmsHttpTemplate;
}

const json = { Accept: 'application/json' };
const smsIrKey = { 'X-API-KEY': '{api_key}', ...json };
const SMS_IR = 'https://api.sms.ir/v1';
const PAYAMAK = 'https://rest.payamak-panel.com/api/SendSMS';
const panelLogin = { username: '{username}', password: '{password}' };
const GHASEDAK = 'https://gateway.ghasedak.me/rest/api/v1/WebService';
const ghasedakKey = { ApiKey: '{api_key}' };
const IRAN_PAYAMAK = 'https://api.iranpayamak.com/ws/v1';
const iranPayamakKey = { 'Api-Key': '{api_key}', ...json };
const IPPANEL = 'https://edge.ippanel.com/v1/api';
const ippanelKey = { Authorization: '{api_key}' };

const smsir: SmsPreset = {
  secrets: ['api_key'],
  template: {
    recipient_format: 'national',
    send: {
      method: 'POST',
      url: `${SMS_IR}/send/bulk`,
      headers: smsIrKey,
      body: {
        format: 'json',
        fields: { lineNumber: '{line:number}', messageText: '{text}', mobiles: ['{to}'] },
      },
      ok: { path: 'status', equals: '1' },
      message_id: 'data.messageIds.0',
    },
    health: {
      method: 'GET',
      url: `${SMS_IR}/credit`,
      headers: smsIrKey,
      ok: { path: 'status', equals: '1' },
    },
    inbound: {
      mode: 'polling',
      // `live` (today's messages, newest first) does not mark them read, unlike `latest`.
      request: {
        method: 'GET',
        url: `${SMS_IR}/receive/live?pageSize=100&pageNumber=1&sortByNewest=true`,
        headers: smsIrKey,
        ok: { path: 'status', equals: '1' },
      },
      items: 'data',
      fields: {
        id: 'receiveReturnId',
        from: 'mobile',
        text: 'messageText',
        date: 'receivedDateTime',
        to: 'number',
      },
    },
  },
};

/** Melipayamak and FaraPayamak share the payamak-panel platform; HTTP 200 also on errors. */
const payamakPanel: SmsPreset = {
  secrets: ['username', 'password'],
  template: {
    recipient_format: 'national',
    send: {
      method: 'POST',
      url: `${PAYAMAK}/SendSMS`,
      body: {
        format: 'form',
        fields: { ...panelLogin, to: '{to}', from: '{line}', text: '{text}', isflash: 'false' },
      },
      ok: { path: 'RetStatus', equals: '1' },
      message_id: 'Value',
    },
    health: {
      method: 'POST',
      url: `${PAYAMAK}/GetCredit`,
      body: { format: 'form', fields: panelLogin },
      ok: { path: 'RetStatus', equals: '1' },
    },
    // Panel setting «انتقال ترافیک»: the webhook URL + `?from=$FROM$&to=$TO$&body=$TEXT$`.
    inbound: { mode: 'webhook', fields: { from: 'from', text: 'body', to: 'to' } },
  },
};

const ghasedak: SmsPreset = {
  secrets: ['api_key'],
  template: {
    recipient_format: 'national',
    send: {
      method: 'POST',
      url: `${GHASEDAK}/SendSingleSMS`,
      headers: ghasedakKey,
      body: {
        format: 'json',
        fields: {
          lineNumber: '{line}',
          receptor: '{to}',
          message: '{text}',
          clientReferenceId: '{ref}',
        },
      },
      ok: { path: 'isSuccess', equals: 'true' },
      message_id: 'data.messageId',
    },
    health: {
      method: 'GET',
      url: `${GHASEDAK}/GetAccountInformation`,
      headers: ghasedakKey,
      ok: { path: 'isSuccess', equals: 'true' },
    },
    inbound: {
      mode: 'polling',
      request: {
        method: 'GET',
        url: `${GHASEDAK}/GetReceivedSmses?LineNumber={line}&IsRead=0`,
        headers: ghasedakKey,
        ok: { path: 'isSuccess', equals: 'true' },
      },
      items: 'data.items',
      fields: { id: 'id', from: 'sender', text: 'message', date: 'receiveDate', to: 'lineNumber' },
    },
  },
};

/** Faraz SMS's current platform; the inbox has no message id (dedupe by sender, text and date). */
const iranpayamak: SmsPreset = {
  secrets: ['api_key'],
  template: {
    recipient_format: 'national',
    send: {
      method: 'POST',
      url: `${IRAN_PAYAMAK}/sms/simple`,
      headers: { ...iranPayamakKey, 'Idempotency-Key': '{ref}' },
      body: {
        format: 'json',
        fields: {
          text: '{text}',
          line_number: '{line}',
          number_format: 'english',
          recipients: ['{to}'],
        },
      },
      ok: { path: 'status', equals: 'success' },
      message_id: 'data.id',
    },
    health: {
      method: 'GET',
      url: `${IRAN_PAYAMAK}/account/balance`,
      headers: iranPayamakKey,
      ok: { path: 'status', equals: 'success' },
    },
    inbound: {
      mode: 'polling',
      request: {
        method: 'GET',
        url: `${IRAN_PAYAMAK}/inbox?page=1&limit=50`,
        headers: iranPayamakKey,
        ok: { path: 'status', equals: 'success' },
      },
      items: 'data.data',
      fields: { from: 'from', text: 'text', date: 'recievedAt', to: 'to' },
    },
  },
};

/** IPPanel Edge (older Faraz SMS accounts); the inbox is read after the last stored id. */
const ippanel: SmsPreset = {
  secrets: ['api_key'],
  template: {
    recipient_format: 'e164',
    send: {
      method: 'POST',
      url: `${IPPANEL}/send`,
      headers: ippanelKey,
      body: {
        format: 'json',
        fields: {
          sending_type: 'webservice',
          from_number: '{line}',
          message: '{text}',
          params: { recipients: ['{to}'] },
        },
      },
      ok: { path: 'meta.status', equals: 'true' },
      message_id: 'data.message_outbox_ids.0',
    },
    health: {
      method: 'GET',
      url: `${IPPANEL}/payment/credit/mine`,
      headers: ippanelKey,
      ok: { path: 'meta.status', equals: 'true' },
    },
    inbound: {
      mode: 'polling',
      request: {
        method: 'POST',
        url: `${IPPANEL}/report/messages-inbox`,
        headers: ippanelKey,
        body: {
          format: 'json',
          fields: { page: 1, per_page: 100, filters: { from_id: '{cursor:number}' } },
        },
        ok: { path: 'meta.status', equals: 'true' },
      },
      items: 'data',
      fields: {
        id: 'messages_inbox_id',
        from: 'from',
        text: 'message',
        date: 'time',
        to: 'number',
      },
    },
  },
};

export const SMS_PRESETS = { smsir, payamak_panel: payamakPanel, ghasedak, iranpayamak, ippanel };
export type SmsPresetId = keyof typeof SMS_PRESETS;
