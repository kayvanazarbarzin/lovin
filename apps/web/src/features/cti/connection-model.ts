// PBX admin panel model (T-219): API shapes, form → request body, and action outcome messages.
// Secrets typed into the form go straight to the API; they are never echoed back or kept here.
import type { MessageKey, Translate } from '@lavin/i18n';

export type ConnectionStatus = 'connected' | 'disconnected' | 'disabled' | 'error';

export interface Connection {
  id: string;
  name: string;
  status: ConnectionStatus;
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
  | { ok: false; code: string; detail?: string; values?: Record<string, string | number> };

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

function account(form: FormData, prefix: 'events' | 'control') {
  const username = text(form, `${prefix}_username`);
  const secret = String(form.get(`${prefix}_secret`) ?? '');
  return username && secret ? { username, secret } : undefined;
}

/** Request body for POST (create) or PUT (new version); empty account fields keep the active one. */
export function connectionBody(form: FormData) {
  const events = account(form, 'events');
  const control = account(form, 'control');
  return {
    name: text(form, 'name'),
    host: text(form, 'host'),
    port: Number(text(form, 'port')),
    tls: form.get('tls') === 'on',
    timezone: text(form, 'timezone') || 'Asia/Tehran',
    inbound_contexts: text(form, 'inbound_contexts')
      .split(/[,،\s]+/)
      .filter(Boolean),
    outbound_context: text(form, 'outbound_context') || 'from-internal',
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
]);

export function ctiOutcomeMessage(outcome: CtiOutcome, t: Translate): string {
  if (outcome.ok) return t(outcome.message, outcome.values);
  if (outcome.code === 'AUTHZ_DENIED') return t('common.forbidden');
  if (outcome.code === 'TEST_FAILED')
    return t('cti.done.testFailed', { detail: outcome.detail ?? '', ...outcome.values });
  if (!PROBLEMS.has(outcome.code)) return t('common.error');
  return t(`cti.problem.${outcome.code}` as MessageKey, { detail: outcome.detail ?? '' });
}
