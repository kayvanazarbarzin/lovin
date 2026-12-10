// Runbook drill steps (T-419) that run in the API container of `lavin-runbooks`: break-glass sign-in
// with OTP (break-glass.md) and AI model and prompt rollback (ai-rollback.md). Each follows the
// runbook's steps through the same API, Keycloak pages and admin calls a person would use, and
// returns checks with ids and statuses only.
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { AI_MODELS_DEFAULT } from '@lavin/settings';
import type pg from 'pg';
import {
  browserLogin,
  decodeJwt,
  type OidcClient,
} from '../../keycloak-realm/src/browser-login.ts';
import { apiAs, send, waitFor } from './http.ts';
import { adminToken, userToken } from './keycloak.ts';
import { check, type Check, type StepResult } from './runbooks-check.ts';

const API = 'http://api:3001/api/v1';
const KEYCLOAK = 'http://keycloak:8080';
const REALM_ADMIN = `${KEYCLOAK}/admin/realms/lavin`;

export function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The Lavin API as one of the drill's people (`rb-super`, `rb-security`, `rb-ai`). */
export function as(who: 'super' | 'security' | 'ai') {
  const user = { subject: '', username: `rb-${who}`, password: env('RUNBOOKS_USER_PASSWORD') };
  return apiAs(API, () => userToken(user));
}

/** Keycloak's admin REST API as the master admin (the console the runbook names). */
async function realmAdmin<T>(path: string, init: { method?: string; body?: unknown } = {}) {
  const token = await adminToken(env('KEYCLOAK_ADMIN_USER'), env('KEYCLOAK_ADMIN_PASSWORD'));
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const body = init.body === undefined ? null : JSON.stringify(init.body);
  return send<T>(`${REALM_ADMIN}${path}`, { method: init.method ?? 'GET', headers, body });
}

const web = (): OidcClient => ({
  issuer: `${KEYCLOAK}/realms/lavin`,
  clientId: 'lavin-web',
  clientSecret: env('KEYCLOAK_WEB_CLIENT_SECRET'),
  redirectUri: `${env('LAVIN_WEB_URL')}/auth/callback`,
});

/** install-upgrade.md step 8: the security setting, proposed by IAM and approved by a second
 * person; the API applies it to Keycloak. */
async function requireAdminOtp(): Promise<Check> {
  const proposed = await as('super')('PUT', '/admin/settings/identity.admin_otp', {
    body: { value: true },
    ifMatch: '"0"',
  });
  const { version } = proposed.body as { version?: number };
  const approved = await as('security')('POST', '/admin/settings/identity.admin_otp/approve', {
    body: { version },
  });
  const flow = await waitFor('admin OTP flow in Keycloak', async () => {
    const realm = await realmAdmin<{ browserFlow?: string }>('');
    return realm.body.browserFlow === 'lavin-browser-admin-otp'
      ? realm.body.browserFlow
      : undefined;
  });
  const detail = `PUT ${proposed.status}, approve ${approved.status}, flow ${flow}`;
  return check(
    'break-glass',
    'admin OTP on (proposed + approved)',
    approved.status === 200,
    detail,
  );
}

/** "After use": password reset in the admin console, old refused, new + OTP works, LOGIN events. */
async function afterUse(totpSecret: string): Promise<Check[]> {
  const found = await realmAdmin<{ id: string }[]>('/users?username=breakglass&exact=true');
  const id = found.body[0]?.id ?? '';
  const password = env('RUNBOOKS_BREAKGLASS_NEW');
  const reset = await realmAdmin(`/users/${id}/reset-password`, {
    method: 'PUT',
    body: { type: 'password', value: password, temporary: false },
  });
  const old = await browserLogin(web(), {
    username: 'breakglass',
    password: env('KEYCLOAK_BREAKGLASS_PASSWORD'),
  });
  await pause(31_000); // the next OTP window: Keycloak refuses a code that was used before
  const next = await browserLogin(web(), {
    username: 'breakglass',
    password,
    totpSecret,
    totpStepOffset: 1,
  });
  const events = await realmAdmin<unknown[]>(`/events?type=LOGIN&user=${id}`);
  const logins = Array.isArray(events.body) ? events.body.length : 0;
  return [
    check(
      'break-glass',
      'password reset; old refused, new + OTP signs in',
      reset.status === 204 && old.kind === 'failed' && next.kind === 'tokens',
      `reset ${reset.status}, old ${old.kind}, new ${next.kind}`,
    ),
    check('break-glass', 'LOGIN events recorded', logins >= 3, `${logins} LOGIN events`),
  ];
}

export async function breakGlass(): Promise<StepResult> {
  const checks = [await requireAdminOtp()];
  const user = { username: 'breakglass', password: env('KEYCLOAK_BREAKGLASS_PASSWORD') };
  const enrolled = await browserLogin(web(), { ...user, enrolTotp: true });
  if (enrolled.kind !== 'tokens' || !enrolled.totpSecret) {
    throw new Error(`break-glass OTP enrolment: ${enrolled.kind}`);
  }
  const claims = decodeJwt(enrolled.accessToken);
  const roles = (claims['realm_access'] as { roles?: string[] } | undefined)?.roles ?? [];
  const own = roles.includes('super_admin') && claims['tenant_id'] === env('LAVIN_TENANT_ID');
  checks.push(check('break-glass', 'first sign-in enrols OTP', own, 'super_admin, tenant claim'));
  const plain = await browserLogin(web(), user);
  const withOtp = await browserLogin(web(), {
    ...user,
    totpSecret: enrolled.totpSecret,
    totpStepOffset: 1,
  });
  const otp = plain.kind === 'otp-required' && withOtp.kind === 'tokens';
  checks.push(
    check(
      'break-glass',
      'password alone asks for OTP; with OTP signs in',
      otp,
      `${plain.kind}, ${withOtp.kind}`,
    ),
  );
  const token = withOtp.kind === 'tokens' ? withOtp.accessToken : '';
  const system = await send(`${API}/admin/system`, {
    headers: { authorization: `Bearer ${token}` },
  });
  checks.push(
    check('break-glass', '/admin/system as break-glass', system.status === 200, `${system.status}`),
  );
  checks.push(...(await afterUse(enrolled.totpSecret)));
  return { checks };
}

/** After `.env` holds the new password and the realm was applied again (`stack:up`). */
export async function breakGlassKept(): Promise<StepResult> {
  const fresh = await browserLogin(web(), {
    username: 'breakglass',
    password: env('KEYCLOAK_BREAKGLASS_PASSWORD'),
  });
  const old = await browserLogin(web(), {
    username: 'breakglass',
    password: env('RUNBOOKS_BREAKGLASS_OLD'),
  });
  const kept = fresh.kind === 'otp-required' && old.kind === 'failed';
  const detail = `new password: ${fresh.kind}, old: ${old.kind}`;
  return {
    checks: [check('break-glass', 'after stack:up: new password and OTP kept', kept, detail)],
  };
}

/** The prompt history a rollback needs: v1 was active (approved), v2 replaced it. */
export async function seedPrompts(pool: pg.Pool, tenant: string) {
  const insert = `INSERT INTO aiml.prompt_version
      (tenant_id, prompt_key, version, body, model_ref, params, status, created_by, approved_by)
    VALUES ($1, 'ai.reply', $2, $3, 'chat', '{"max_tokens":200,"temperature":0}', $4, $5, $6)`;
  const good = 'فقط از منابع داده‌شده، کوتاه و به فارسی پاسخ بده.';
  await pool.query(insert, [tenant, 1, good, 'retired', randomUUID(), randomUUID()]);
  const bad = 'پاسخ را طولانی و با همهٔ جزئیات بنویس.';
  await pool.query(insert, [tenant, 2, bad, 'active', randomUUID(), randomUUID()]);
}

async function modelRollback(): Promise<Check> {
  const api = as('super');
  const path = '/admin/settings/ai.models';
  type Change = { version: number; status: string };
  const first = await api<Change>('PUT', path, {
    body: { value: AI_MODELS_DEFAULT },
    ifMatch: '"0"',
  });
  const slow = { ...AI_MODELS_DEFAULT, chat: { provider: 'ollama', model: 'qwen2.5:14b' } };
  const second = await api<Change>('PUT', path, {
    body: { value: slow },
    ifMatch: `"${first.body.version}"`,
  });
  const back = await api<Change>('POST', `${path}/rollback`, {
    body: { to_version: first.body.version },
  });
  const listed = await api<{ key: string; value: { chat?: { model?: string } } }[]>(
    'GET',
    '/admin/settings?namespace=ai',
  );
  const chat = listed.body.find((item) => item.key === 'ai.models')?.value.chat?.model;
  const ok =
    back.status === 200 && back.body.status === 'active' && chat === AI_MODELS_DEFAULT.chat.model;
  const detail = `PUT ${first.status}, ${second.status}; rollback ${back.status} → v${back.body.version} ${back.body.status}; chat ${chat}`;
  return check('ai-rollback', 'ai.models back to the previous version', ok, detail);
}

async function promptRollback(pool: pg.Pool): Promise<Check> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM aiml.prompt_version WHERE tenant_id = $1 AND prompt_key = 'ai.reply' ORDER BY version",
    [env('LAVIN_TENANT_ID')],
  );
  const [previous, current] = rows.map((row) => row.id);
  const api = as('ai');
  const back = await api<{ status: string }>('POST', `/ai/prompts/${previous}/rollback`);
  const replaced = await api<{ status: string }>('GET', `/ai/prompts/${current}`);
  const trail = await pool.query<{ audits: number; events: number }>(
    `SELECT (SELECT count(*)::int FROM logs.audit_event WHERE action = 'ai.prompt.rollback' AND entity_id = $1::text) AS audits,
            (SELECT count(*)::int FROM evnt.outbox WHERE event_type = 'ai.prompt.changed.v1' AND aggregate_id = $2::uuid) AS events`,
    [previous, previous],
  );
  const { audits = 0, events = 0 } = trail.rows[0] ?? {};
  const ok =
    back.body.status === 'active' &&
    replaced.body.status === 'rolled_back' &&
    audits > 0 &&
    events > 0;
  const detail = `v1 ${back.status} ${back.body.status}, v2 ${replaced.body.status}, audit ${audits}, events ${events}`;
  return check('ai-rollback', 'prompt back to the previously active version', ok, detail);
}

export async function aiRollback(pool: pg.Pool): Promise<StepResult> {
  return { checks: [await modelRollback(), await promptRollback(pool)] };
}
