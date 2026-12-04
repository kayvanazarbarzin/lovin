// Inbound media (T-204, ADR-005 §Channel 4): webhooks store only the provider's file reference; this
// job downloads each file through the Bot API (tenant proxy applies), checks it against the tenant's
// upload policy (size, allowed types by content signature) and antivirus setting, then stores it
// under `<tenant>/chnl/<message>/<n>`. Refused files are kept as a reason, never as bytes. A file
// whose scan cannot run yet stays pending and is retried; after MAX_ATTEMPTS it is refused.
import { detectFileType, scanBuffer, type ClamdConfig, type ObjectStore } from '@lavin/files';
import { readFilePolicy, type FilePolicy, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { botApi, BotApiError, type BotProvider } from './bot-api.ts';
import { BotAccountError, loadBotAccount, type BotAccount } from './bot-send.ts';

const MAX_ATTEMPTS = 5;

export interface MediaDeps {
  pool: Pool;
  kek: Kek;
  store: ObjectStore;
  clamd: ClamdConfig | null;
  baseUrls?: Partial<Record<BotProvider, string>>;
}

interface Attachment {
  kind: 'photo' | 'document';
  provider_file_id: string;
  content_type?: string | null;
  size?: number | null;
  object_key?: string;
  file_type?: string;
  rejected?: string;
  attempts?: number;
}

interface Pending {
  id: string;
  tenant_id: string;
  account_id: string;
  provider: BotProvider;
  attachments: Attachment[];
}

const open = (attachment: Attachment) =>
  (attachment.kind === 'photo' || attachment.kind === 'document') &&
  !attachment.object_key &&
  !attachment.rejected;

type Outcome = Partial<Attachment>;

async function download(account: BotAccount, attachment: Attachment, maxBytes: number) {
  // Only Bale/Telegram rows are selected (see fetchInboundMedia); Rubika has no media capability.
  const api = botApi({
    provider: account.provider as BotProvider,
    token: account.options.token,
    ...(account.options.baseUrl ? { baseUrl: account.options.baseUrl } : {}),
    ...(account.options.dispatcher ? { dispatcher: account.options.dispatcher } : {}),
  });
  const file = await api.getFile(attachment.provider_file_id);
  if (!file.file_path) throw new BotApiError('Bot API', 'getFile', { description: 'no file_path' });
  return api.download(file.file_path, maxBytes);
}

/** Policy + AV verdict for downloaded bytes: `ok`, a refusal reason, or `retry`. */
async function verdict(deps: MediaDeps, policy: FilePolicy, body: Buffer, contentType: string) {
  const type = detectFileType(body, contentType, policy.allowedTypes);
  if (!type) return { rejected: 'type_not_allowed' } as const;
  if (policy.antivirus !== 'clamav') return { type } as const;
  if (!deps.clamd) return { retry: true } as const;
  const scan = await scanBuffer(deps.clamd, body);
  if (scan.status === 'infected') return { rejected: 'infected' } as const;
  if (scan.status === 'unavailable') return { retry: true } as const;
  return { type } as const;
}

async function fetchOne(
  deps: MediaDeps,
  context: { account: BotAccount; policy: FilePolicy; key: string },
  attachment: Attachment,
): Promise<Outcome> {
  const { account, policy, key } = context;
  if ((attachment.size ?? 0) > policy.maxBytes) return { rejected: 'too_large' };
  let body: Buffer;
  try {
    body = await download(account, attachment, policy.maxBytes);
  } catch (error) {
    if (error instanceof BotApiError && error.message.endsWith('too large'))
      return { rejected: 'too_large' };
    return { attempts: (attachment.attempts ?? 0) + 1 };
  }
  const contentType =
    attachment.content_type ??
    (attachment.kind === 'photo' ? 'image/jpeg' : 'application/octet-stream');
  const result = await verdict(deps, policy, body, contentType);
  if ('rejected' in result) return { rejected: result.rejected };
  if ('retry' in result) return { attempts: (attachment.attempts ?? 0) + 1 };
  await deps.store.put(key, body, contentType);
  return { object_key: key, file_type: result.type, size: body.length };
}

async function processMessage(deps: MediaDeps, row: Pending) {
  let account: BotAccount;
  try {
    account = await loadBotAccount(deps, { accountId: row.account_id, provider: row.provider });
  } catch (error) {
    if (error instanceof BotAccountError) return; // inactive account: try again once it is back
    throw error;
  }
  const policy = await readFilePolicy(deps.pool, row.tenant_id);
  const attachments: Attachment[] = [];
  for (const [index, attachment] of row.attachments.entries()) {
    if (!open(attachment)) {
      attachments.push(attachment);
      continue;
    }
    const key = `${row.tenant_id}/chnl/${row.id}/${index}`;
    const next = { ...attachment, ...(await fetchOne(deps, { account, policy, key }, attachment)) };
    if (open(next) && (next.attempts ?? 0) >= MAX_ATTEMPTS) next.rejected = 'unavailable';
    attachments.push(next);
  }
  await deps.pool.query('UPDATE chnl.message SET attachments = $2 WHERE id = $1', [
    row.id,
    JSON.stringify(attachments),
  ]);
}

/** One pass over inbound Bot API messages with unfetched files; returns how many were handled. */
export async function fetchInboundMedia(deps: MediaDeps, limit = 20): Promise<number> {
  const { rows } = await deps.pool.query<Pending>(
    `SELECT m.id, m.tenant_id, m.account_id, a.provider, m.attachments
       FROM chnl.message m JOIN chnl.account a ON a.id = m.account_id
      WHERE m.direction = 'in' AND a.provider IN ('bale', 'telegram')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(m.attachments) f
                     WHERE f->>'kind' IN ('photo', 'document')
                       AND NOT f ? 'object_key' AND NOT f ? 'rejected')
      ORDER BY m.created_at, m.id LIMIT $1`,
    [limit],
  );
  for (const row of rows) await processMessage(deps, row);
  return rows.length;
}
