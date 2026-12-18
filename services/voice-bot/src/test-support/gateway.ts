// Test support (T-558): a migrated database and the AI gateway in this process with a test token
// issuer, and tenants with their own flag, bot minutes, STT minutes and `cti.voice_bot`, so the bot
// meets the gateway's real checks when a call arrives.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildServer, ollamaDriver, serviceTokenVerifier } from '@lavin/ai-gateway';
import { parseMatrix, seedMatrix } from '@lavin/authz';
import { CATALOG, syncDefinitions, VOICE_BOT_DEFAULT, type VoiceBotSetting } from '@lavin/settings';
import { createTestIssuer, MIGRATIONS_DIR, startLavinDatabase, withClient } from '@lavin/test-kit';
import pg from 'pg';
import { migrate } from '../../../../tools/db-migrate/src/index.ts';

export interface TenantSettings {
  flag: boolean;
  botMinutes: number;
  sttMinutes: number;
  voice?: Partial<VoiceBotSetting>;
}

async function migratedDatabase(repo: string) {
  const database = await startLavinDatabase();
  const matrix = parseMatrix(await readFile(join(repo, 'docs/security/permission-matrix.csv'), 'utf8'));
  await withClient(database.migrator, async (client) => {
    await migrate(client, MIGRATIONS_DIR);
    await seedMatrix(client, matrix);
  });
  return database;
}

export async function startTestGateway(repo: string, sttJobsDir: string) {
  const [issuer, database] = await Promise.all([createTestIssuer(), migratedDatabase(repo)]);
  const pool = new pg.Pool({ ...database.app, max: 4 });
  await syncDefinitions(pool, CATALOG);
  const app = buildServer({
    pool,
    verify: serviceTokenVerifier({ issuer: issuer.issuer, jwksUrl: 'http://unused.test' }, async () => issuer.publicKey),
    // Not called: these tests give the bot stand-in STT, model and TTS.
    ollama: ollamaDriver({ baseUrl: 'http://127.0.0.1:9' }),
    stt: { jobsDir: sttJobsDir, maxSeconds: 60, pollMs: 20 },
  });
  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  return {
    baseUrl,
    pool,
    issuer,
    /** The bot's own service token for a tenant. */
    token: (tenantId: string) =>
      issuer.token('service-account-lavin-voice-bot', { tenant_id: tenantId, azp: 'lavin-voice-bot', principal_type: 'service' }),
    addTenant: (settings: TenantSettings) => addTenant(pool, settings),
    async stop() {
      await app.close();
      await pool.end();
      await database.container.stop();
    },
  };
}

/** A tenant with its flag, budgets and voice bot setting; its id. */
async function addTenant(pool: pg.Pool, settings: TenantSettings) {
  const id = randomUUID();
  await pool.query(`INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, 'تماس')`, [id, `voice-${id.slice(0, 8)}`]);
  const voice = { ...VOICE_BOT_DEFAULT, ...settings.voice, monthly_minutes: settings.botMinutes };
  const values = { 'feature.cti.voice_bot': settings.flag, 'ai.stt_minutes_per_month': settings.sttMinutes, 'cti.voice_bot': voice };
  for (const [key, value] of Object.entries(values)) {
    await pool.query(
      `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
       VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
      [key, id, JSON.stringify(value), randomUUID()],
    );
  }
  return id;
}

export type TestGateway = Awaited<ReturnType<typeof startTestGateway>>;
