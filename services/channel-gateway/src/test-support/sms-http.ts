// Test support for admin-defined SMS panel accounts (T-531, not exported): a preset's definition
// pointed at a local panel stand-in, and an account row with that definition as its secret.
import { randomBytes } from 'node:crypto';
import {
  SMS_PRESETS,
  storeSecret,
  type Kek,
  type SmsHttpDefinition,
  type SmsPresetId,
} from '@lavin/settings';
import type pg from 'pg';

export const PANEL_SECRETS = {
  api_key: randomBytes(20).toString('hex'),
  username: 'lavin-sms',
  password: randomBytes(16).toString('hex'),
};

/** The preset with every https origin replaced by the stand-in's URL, plus secrets and a line. */
export function presetAt(id: SmsPresetId, panelUrl: string, line = '30001234'): SmsHttpDefinition {
  const preset = SMS_PRESETS[id];
  const template = JSON.parse(
    JSON.stringify(preset.template).replace(/https:\/\/[a-z0-9.-]+/g, panelUrl),
  ) as SmsHttpDefinition;
  const secrets = Object.fromEntries(preset.secrets.map((name) => [name, PANEL_SECRETS[name]]));
  return { ...template, preset: id, secrets, line };
}

export interface SmsAccountInput {
  tenant: string;
  id: string;
  definition: SmsHttpDefinition;
  status?: string;
}

/** An `sms_http` account whose capabilities were verified; returns its webhook alias. */
export async function addSmsAccount(pool: pg.Pool, kek: Kek, input: SmsAccountInput) {
  const name = `chnl.sms_http.${input.id}`;
  await storeSecret(pool, kek, { tenantId: input.tenant, name }, JSON.stringify(input.definition));
  const alias = randomBytes(32).toString('base64url');
  const mode = input.definition.inbound.mode;
  const verified = { supported: true, verified_at: '2026-12-16T00:00:00Z' };
  await pool.query(
    `INSERT INTO chnl.account (id, tenant_id, provider, alias, display_name, credential_ref, mode,
                               status, capabilities)
     SELECT $1, $2, 'sms_http', $3, 'SMS', id, $5, $6, $7 FROM conf.secret_ref
      WHERE tenant_id = $2 AND name = $4`,
    [
      input.id,
      input.tenant,
      alias,
      name,
      mode,
      input.status ?? 'active',
      JSON.stringify({ text: verified, [mode]: verified }),
    ],
  );
  return alias;
}
