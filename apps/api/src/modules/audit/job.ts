import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import { verifyAudit } from './repo.ts';

const DAY = 24 * 60 * 60 * 1000;

/** Verify on startup (also after downtime) and one day after each completed check. */
export function startAuditVerification(db: Pool, logger: FastifyBaseLogger) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let pending: Promise<void>;
  async function run() {
    try {
      const broken = await verifyAudit(db);
      if (broken) logger.error(broken, 'audit chain mismatch');
    } catch {
      logger.error('audit chain verification unavailable');
    }
    if (!stopped)
      timer = setTimeout(() => {
        pending = run();
      }, DAY).unref();
  }
  pending = run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}
