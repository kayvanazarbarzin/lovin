// The voice bot's configuration from the environment (validated at start; values never logged). It
// reaches the AI gateway (AI_GATEWAY_URL) with a token of Keycloak client `lavin-voice-bot`
// (secret KEYCLOAK_VOICE_BOT_CLIENT_SECRET, owner 2026-12-17) and the tts-service job directory
// (TTS_JOBS_DIR), and the API (CORE_API_URL) with the same token for hand-offs (T-559); Asterisk
// connects to VOICE_BOT_PORT. It has no database and no PBX account.
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65_535);
const envSchema = z.object({
  AI_GATEWAY_URL: z.url(),
  CORE_API_URL: z.url(),
  OIDC_ISSUER: z.url().optional(),
  KEYCLOAK_PORT: port.default(8080),
  KEYCLOAK_VOICE_BOT_CLIENT_SECRET: z.string().min(1),
  TTS_JOBS_DIR: z.string().min(1),
  VOICE_BOT_HOST: z.string().min(1).default('0.0.0.0'),
  VOICE_BOT_PORT: port.default(9092),
  /** Written once the bot listens: the container's health check. */
  VOICE_BOT_READY_FILE: z.string().min(1).default('/tmp/voice-bot.ready'),
});

export function loadConfig(env: NodeJS.ProcessEnv) {
  const e = envSchema.parse(env);
  const issuer = e.OIDC_ISSUER ?? `http://localhost:${e.KEYCLOAK_PORT}/realms/lavin`;
  return {
    gatewayUrl: e.AI_GATEWAY_URL.replace(/\/$/, ''),
    apiUrl: e.CORE_API_URL.replace(/\/$/, ''),
    token: {
      tokenUrl: `${issuer}/protocol/openid-connect/token`,
      clientId: 'lavin-voice-bot',
      secret: e.KEYCLOAK_VOICE_BOT_CLIENT_SECRET,
    },
    ttsJobsDir: e.TTS_JOBS_DIR,
    host: e.VOICE_BOT_HOST,
    port: e.VOICE_BOT_PORT,
    readyFile: e.VOICE_BOT_READY_FILE,
  };
}
