// The voice bot's service principal (T-559, T-560, owner 2026-12-18): role `service.voice-bot` with
// `cti.call.transfer` and its data tools' permissions (match the caller to a contact, read the
// caller's cases, open a case, open a callback task), all at tenant scope, bound to Keycloak client
// `lavin-voice-bot`; the tools keep reads to the matched caller. `pnpm org:install` grants it.
import type { ClientBase } from 'pg';
import { grantInstalledService } from '../iam/index.ts';
import { CASE_CREATE, CASE_VIEW, CONTACT_VIEW, TASK_CREATE } from './bot-tools.ts';
import { TRANSFER, VOICE_BOT_CLIENT } from './handoff.ts';

export const grantVoiceBot = (tx: ClientBase, tenantId: string) =>
  grantInstalledService(tx, {
    tenantId,
    clientId: VOICE_BOT_CLIENT,
    name: 'voice-bot',
    displayName: 'ربات صوتی',
    permissions: [TRANSFER, CONTACT_VIEW, CASE_VIEW, CASE_CREATE, TASK_CREATE],
  });
