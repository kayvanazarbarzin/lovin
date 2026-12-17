// `POST /v1/voice/calls` and `POST /v1/voice/calls/{id}/end` (T-558, ADR-014 §5). The voice bot has
// no database access, so it asks here when a call arrives whether it may answer: the flag
// `feature.cti.voice_bot` on, bot minutes (`cti.voice_bot`) and STT minutes left this Jalali month.
// It gets the tenant's consent text, voice and turn limit; any refusal means the bot hands the
// caller to a person without listening. Only the bot's own client may call these routes. The end
// stores the call's length by the gateway's clock, which counts against the bot minutes; an open
// call counts as long as it has lasted, up to the call limit the bot keeps (`max_seconds`).
import { isFeatureEnabled, readVoiceBot } from '@lavin/settings';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ServerOptions } from './options.ts';
import { problem } from './reply.ts';
import { monthStart, remainingMs } from './stt-budget.ts';

const VOICE_BOT_CLIENT = 'lavin-voice-bot';
/** The longest bot call; the bot hands off at `max_seconds`, the minutes left if fewer. */
const MAX_CALL_SECONDS = 600;
const callParams = z.strictObject({ id: z.uuid() });

export function registerVoiceCalls(app: FastifyInstance, options: ServerOptions) {
  app.post('/v1/voice/calls', (request, reply) => openCall(options, request, reply));
  app.post('/v1/voice/calls/:id/end', (request, reply) => endCall(options, request, reply));
}

async function openCall(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  if (request.clientId !== VOICE_BOT_CLIENT) return problem(reply, 403, 'VOICE_BOT_ONLY');
  const { pool } = options;
  const tenantId = request.tenantId;
  if (!options.stt) return problem(reply, 503, 'PROVIDER_NOT_CONFIGURED');
  if (!(await isFeatureEnabled(pool, tenantId, 'feature.cti.voice_bot')))
    return problem(reply, 404, 'FEATURE_DISABLED');
  if ((await remainingMs(pool, tenantId)) <= 0) return problem(reply, 429, 'STT_BUDGET_EXCEEDED');
  const setting = await readVoiceBot(pool, tenantId);
  const opened = await openRow(pool, tenantId, setting.monthly_minutes * 60);
  if (!opened) return problem(reply, 429, 'VOICE_BUDGET_EXCEEDED');
  return reply.code(201).send({
    call_id: opened.id,
    consent_text: setting.consent_text,
    voice: setting.voice,
    speaker: setting.speaker,
    max_turns: setting.max_turns,
    max_seconds: Math.min(MAX_CALL_SECONDS, opened.remaining),
  });
}

/** One statement: the row is written only while this month's calls stay under the budget. */
async function openRow(pool: ServerOptions['pool'], tenantId: string, budgetSeconds: number) {
  const { rows } = await pool.query<{ id: string; remaining: number }>(
    `WITH used AS (
       SELECT coalesce(sum(coalesce(seconds,
                least(ceil(extract(epoch FROM now() - started_at)), $4))), 0) AS seconds
         FROM aiml.voice_call WHERE tenant_id = $1 AND started_at >= $2)
     INSERT INTO aiml.voice_call (tenant_id)
     SELECT $1 FROM used WHERE used.seconds < $3
     RETURNING id, ($3 - (SELECT seconds FROM used))::int AS remaining`,
    [tenantId, monthStart(), budgetSeconds, MAX_CALL_SECONDS],
  );
  return rows[0];
}

async function endCall(options: ServerOptions, request: FastifyRequest, reply: FastifyReply) {
  if (request.clientId !== VOICE_BOT_CLIENT) return problem(reply, 403, 'VOICE_BOT_ONLY');
  const params = callParams.safeParse(request.params);
  if (!params.success) return problem(reply, 404, 'NOT_FOUND');
  // A second report keeps the first length.
  const { rows } = await options.pool.query<{ seconds: number }>(
    `UPDATE aiml.voice_call
        SET ended_at = coalesce(ended_at, now()),
            seconds = coalesce(seconds, ceil(extract(epoch FROM now() - started_at))::int)
      WHERE id = $1 AND tenant_id = $2
      RETURNING seconds`,
    [params.data.id, request.tenantId],
  );
  const row = rows[0];
  if (!row) return problem(reply, 404, 'NOT_FOUND');
  return { seconds: row.seconds };
}
