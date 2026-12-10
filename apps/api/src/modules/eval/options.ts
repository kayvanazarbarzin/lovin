import type { Pool } from 'pg';
import type { AssistDeps } from '../ai/index.ts';
import type { AuditStore } from '../audit/index.ts';

export interface EvalOptions {
  pool: Pool;
  audit: AuditStore;
  /** Chat core for `local_chat` / `channel_stub` targets; unset → those answer 503 AI_NOT_CONFIGURED. */
  assist?: AssistDeps | null;
}
