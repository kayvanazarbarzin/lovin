// Text for an inbox action the API refused (codes of T-209).
import type { MessageKey, Translate } from '@lavin/i18n';
import { LOST_PROBLEMS } from '../../lib/problems.ts';

const REFUSALS: Record<string, MessageKey> = {
  VERSION_MISMATCH: 'inbox.refused.version',
  CONVERSATION_CLOSED: 'inbox.refused.closed',
  CONVERSATION_MERGED: 'inbox.refused.merged',
  UNSUPPORTED_CHANNEL: 'inbox.refused.channel',
  AUTHZ_DENIED: 'inbox.refused.denied',
  NOT_FOUND: 'inbox.refused.notFound',
};

export function refusalText(outcome: { status: number; code: string }, t: Translate): string {
  const key = REFUSALS[outcome.code] ?? LOST_PROBLEMS[outcome.code];
  if (key) return t(key);
  if (outcome.status === 404) return t('inbox.refused.notFound');
  if (outcome.status === 403) return t('inbox.refused.denied');
  return t('inbox.refused.other');
}
