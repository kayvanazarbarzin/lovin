// PBX admin panel model (T-219): API shapes, form → request body, and action outcome messages.
// Secrets typed into the form go straight to the API; they are never echoed back or kept here.
// T-552: a plugin connection (driver `plugin`) takes an events and an optional control secret.
// T-530: a Grandstream UCM connection (driver `grandstream_ucm`) takes the AMI form's fields.
import type { MessageKey, Translate } from '@lavin/i18n';
import { pluginDetail } from '../channels/account-model.ts';
import { problemKey } from '../../lib/problems.ts';

export type ConnectionStatus = 'connected' | 'disconnected' | 'disabled' | 'error';

export interface Connection {
  id: string;
  name: string;
  status: ConnectionStatus;
  /** `asterisk_ami`, `grandstream_ucm` or `plugin`. */
  driver: string;
  plugin_id: string | null;
  /** Of a plugin connection: what its last passed test verified. */
  capabilities?: string[];
  host: string;
  port: number;
  tls: boolean;
  timezone: string;
  inbound_contexts: string[];
  outbound_context: string;
  has_control_account: boolean;
  version: number;
  pending_version: number | null;
}

export type CtiOutcome =
  | { ok: true; message: MessageKey; values?: Record<string, string | number> }
  | {
      ok: false;
      code: string;
      detail?: string;
      /** The failed check's name, so a plugin check's detail word can be translated. */
      check?: string;
      values?: Record<string, string | number>;
    };

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

/** The form's driver choices, in the order offered. */
export const FORM_DRIVERS = ['ami', 'ucm', 'plugin'] as const;
export type FormDriver = (typeof FORM_DRIVERS)[number];

export function formDriver(driver: string | undefined): FormDriver {
  if (driver === 'plugin') return 'plugin';
  return driver === 'grandstream_ucm' ? 'ucm' : 'ami';
}

function account(form: FormData, prefix: 'events' | 'control') {
  const username = text(form, `${prefix}_username`);
  const secret = String(form.get(`${prefix}_secret`) ?? '');
  return username && secret ? { username, secret } : undefined;
}

const contexts = (form: FormData) => ({
  timezone: text(form, 'timezone') || 'Asia/Tehran',
  inbound_contexts: text(form, 'inbound_contexts')
    .split(/[,،\s]+/)
    .filter(Boolean),
  outbound_context: text(form, 'outbound_context') || 'from-internal',
});

/** A plugin connection; the plugin is picked only on create, empty secrets keep the active ones. */
function pluginBody(form: FormData) {
  const plugin = text(form, 'plugin_id');
  const events = String(form.get('events_secret') ?? '');
  const control = String(form.get('control_secret') ?? '');
  return {
    driver: 'plugin',
    ...(plugin ? { plugin_id: plugin } : {}),
    name: text(form, 'name'),
    ...contexts(form),
    ...(events ? { events_secret: events } : {}),
    ...(form.get('remove_control') === 'on'
      ? { control_secret: null }
      : control
        ? { control_secret: control }
        : {}),
  };
}

/** Request body for POST (create) or PUT (new version); empty account fields keep the active one. */
export function connectionBody(form: FormData) {
  if (text(form, 'driver') === 'plugin') return pluginBody(form);
  const events = account(form, 'events');
  const control = account(form, 'control');
  return {
    ...(text(form, 'driver') === 'ucm' ? { driver: 'grandstream_ucm' } : {}),
    name: text(form, 'name'),
    host: text(form, 'host'),
    port: Number(text(form, 'port')),
    tls: form.get('tls') === 'on',
    ...contexts(form),
    ...(events ? { events_account: events } : {}),
    ...(form.get('remove_control') === 'on'
      ? { control_account: null }
      : control
        ? { control_account: control }
        : {}),
  };
}

/** "101 <user id>" per line → mapping list; malformed lines are reported by their number. */
export function parseExtensions(input: string) {
  const extensions: { extension: string; user_id: string }[] = [];
  const bad: number[] = [];
  input.split('\n').forEach((line, index) => {
    const parts = line.trim().split(/\s+/);
    if (parts.length === 1 && parts[0] === '') return;
    if (parts.length === 2 && parts[0] && parts[1])
      extensions.push({ extension: parts[0], user_id: parts[1] });
    else bad.push(index + 1);
  });
  return { extensions, bad };
}

const PROBLEMS = new Set([
  'NAME_TAKEN',
  'NO_PENDING_VERSION',
  'VERSION_CHANGED',
  'TEST_TIMEOUT',
  'NO_ACTIVE_VERSION',
  'EVENTS_ACCOUNT_REQUIRED',
  'UNKNOWN_USER',
  'VALIDATION_FAILED',
  'PLUGIN_NOT_FOUND',
  'PLUGIN_NOT_ENABLED',
  'PLUGIN_ADAPTER_MISSING',
  'DRIVER_MISMATCH',
]);

export function ctiOutcomeMessage(outcome: CtiOutcome, t: Translate): string {
  if (outcome.ok) return t(outcome.message, outcome.values);
  if (outcome.code === 'AUTHZ_DENIED') return t('common.forbidden');
  if (outcome.code === 'TEST_FAILED' || outcome.code === 'TEST_PENDING') {
    const raw = outcome.detail ?? '';
    const detail = outcome.check?.startsWith('plugin.') ? pluginDetail(raw, t) : raw;
    const key = outcome.code === 'TEST_PENDING' ? 'cti.done.testPending' : 'cti.done.testFailed';
    return t(key, { detail, ...outcome.values });
  }
  if (!PROBLEMS.has(outcome.code)) return t(problemKey({}, { code: outcome.code }));
  return t(`cti.problem.${outcome.code}` as MessageKey, { detail: outcome.detail ?? '' });
}
