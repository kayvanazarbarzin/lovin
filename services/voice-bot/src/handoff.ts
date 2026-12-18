// Hand-off through the API (T-559, ADR-014 §4): the bot asks `POST /cti/calls/handoff` as its own
// service principal with the caller's channel id, the reason and the turn texts (masked by the
// API before storage); cti-gateway then redirects the channel, so the bot has no PBX account.
// 202: the PBX will take the call. No answer (timeout, network) may still be a stored request, so
// the bot waits as after a 202. Any refusal (no such live call, already handed off, no target) is an
// error for the log, and the bot lets the dialplan go on.
import type { HandoffRequest } from './call.ts';
import type { GatewayOptions } from './speech.ts';

const ROLES = { user: 'caller', assistant: 'bot' } as const;
const MAX_TURNS = 24;
const MAX_TEXT = 2_000;

/** The turns the agent sees: the caller's and the bot's lines, the last MAX_TURNS of them. */
export function handoffTurns(lines: HandoffRequest['lines']) {
  return lines
    .flatMap(({ role, content }) =>
      role === 'system' || !content.trim() ? [] : [{ role: ROLES[role], text: content.slice(0, MAX_TEXT) }],
    )
    .slice(-MAX_TURNS);
}

/** True once the API accepted the hand-off; false when the call has no channel id to name. */
export function apiHandoff(api: GatewayOptions) {
  return async (request: HandoffRequest): Promise<boolean> => {
    if (!request.uniqueId) return false;
    const response = await fetch(`${api.baseUrl}/api/v1/cti/calls/handoff`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await api.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        channel_id: request.uniqueId,
        reason: request.reason,
        turns: handoffTurns(request.lines),
      }),
      signal: AbortSignal.timeout(5_000),
    }).catch(() => undefined);
    if (!response || response.status === 202) return true;
    const json = response.headers.get('content-type')?.includes('json');
    const code = json ? String(((await response.json()) as { code?: unknown }).code ?? '') : '';
    if (!json) await response.body?.cancel();
    throw new Error(`hand-off refused: ${response.status} ${code}`.trim());
  };
}
