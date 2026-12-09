// docker compose for the AT-12 offline project (T-333): the base stack plus the offline overlay,
// as project `lavin-offline`, so a running `lavin` stack is untouched. Commands get this process's
// environment (loaded from .env) plus per-run engine secrets; nothing here prints a value.
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

export const PROJECT = 'lavin-offline';
const FILES = ['infra/compose/docker-compose.yml', 'infra/compose/docker-compose.offline.yml'];
/** Profiles of the engines AT-12 uses; services are always named, so nothing else starts. */
const PROFILES = ['core', 'crm', 'bpm', 'ai', 'offline'].flatMap((name) => ['--profile', name]);
/**
 * Engine-local secrets an install may not have set; this throwaway stack derives its own from a
 * secret it already has (stable across reruns of a kept stack: Flowable stores its admin at first
 * start), never written to disk.
 */
const RUN_SECRETS = [
  'FLOWABLE_REST_PASSWORD',
  'CORTEZA_JWT_SECRET',
  'KEYCLOAK_ADMIN_API_CLIENT_SECRET',
];

export type Env = Record<string, string | undefined>;

export function runEnv(base: Env): Env {
  const env = { ...base };
  const key = String(base['POSTGRES_SUPERUSER_PASSWORD']);
  for (const name of RUN_SECRETS) {
    env[name] ||= createHmac('sha256', key).update(`at12:${name}`).digest('hex');
  }
  return env;
}

export interface Outcome {
  status: number;
  stdout: string;
  stderr: string;
}

/** Runs `docker compose <args>`; `show` streams its output instead of capturing it. */
export function compose(env: Env, args: string[], show = false): Outcome {
  const files = FILES.flatMap((file) => ['-f', file]);
  const result = spawnSync('docker', ['compose', '-p', PROJECT, ...files, ...PROFILES, ...args], {
    env,
    encoding: 'utf8',
    stdio: show ? ['ignore', 'inherit', 'inherit'] : 'pipe',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Like `compose`, but a non-zero exit is an error naming the step. */
export function must(env: Env, step: string, args: string[], show = false): Outcome {
  const outcome = compose(env, args, show);
  if (outcome.status !== 0) {
    throw new Error(`${step} failed (exit ${outcome.status}): ${outcome.stderr.slice(-800)}`);
  }
  return outcome;
}
