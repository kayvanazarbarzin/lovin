// Entry point. From repo root: `pnpm ai:dev` (reads .env; Ollama from `pnpm stack:up:ai`).
// Env: OIDC_ISSUER (or KEYCLOAK_PORT), OIDC_JWKS_URL, LAVIN_APP_DB_PASSWORD, OLLAMA_URL,
// optional VLLM_URL, LAVIN_KEK_FILE (remote API key), AI_GATEWAY_PORT, STT_JOBS_DIR (the STT
// runner's job directory, T-517; with STT_WAIT_SECONDS, STT_MAX_SECONDS). The active `ai.ollama_url` /
// `ai.vllm_url` settings win over OLLAMA_URL / VLLM_URL per call (T-350). Logs are JSON lines
// without request bodies.
import { loadKek } from '@lavin/settings';
import pg from 'pg';
import { serviceTokenVerifier } from './auth.ts';
import { ollamaDriver } from './ollama-driver.ts';
import { openAiCompatibleDriver } from './openai-driver.ts';
import { buildServer } from './server.ts';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const env = process.env;
const pool = new pg.Pool({
  host: env['POSTGRES_HOST'] ?? '127.0.0.1',
  port: Number(env['POSTGRES_PORT'] ?? 5432),
  user: 'lavin_app',
  password: required('LAVIN_APP_DB_PASSWORD'),
  database: 'lavin',
  max: 10,
});
// Same issuer default as apps/api: the browser-facing Keycloak URL.
const issuer =
  env['OIDC_ISSUER'] ?? `http://localhost:${env['KEYCLOAK_PORT'] ?? 8080}/realms/lavin`;
const vllmUrl = env['VLLM_URL'];
const kekFile = env['LAVIN_KEK_FILE'];
const sttJobsDir = env['STT_JOBS_DIR'];
const seconds = (name: string) => (env[name] ? Number(env[name]) : undefined);
const stt = sttJobsDir && {
  jobsDir: sttJobsDir,
  waitMs: (seconds('STT_WAIT_SECONDS') ?? 3_600) * 1000,
  maxSeconds: seconds('STT_MAX_SECONDS') ?? 7_200,
};

const app = buildServer({
  pool,
  verify: serviceTokenVerifier({
    issuer,
    jwksUrl: env['OIDC_JWKS_URL'] ?? `${issuer}/protocol/openid-connect/certs`,
  }),
  ollama: ollamaDriver({ baseUrl: env['OLLAMA_URL'] ?? 'http://127.0.0.1:11434' }),
  ...(vllmUrl ? { vllm: openAiCompatibleDriver({ baseUrl: vllmUrl, label: 'vllm' }) } : {}),
  ...(kekFile ? { kek: await loadKek(kekFile) } : {}),
  ...(stt ? { stt } : {}),
  version: env['LAVIN_VERSION'] ?? null,
  onError: (error) =>
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'ai-gateway.error',
        error: error instanceof Error ? error.message : String(error),
      }),
    ),
});
const port = Number(env['AI_GATEWAY_PORT'] ?? 8090);
await app.listen({ host: env['AI_GATEWAY_HOST'] ?? '127.0.0.1', port });
console.info(`[ai-gateway] listening on ${port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
}
