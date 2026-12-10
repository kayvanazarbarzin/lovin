// docker compose for the acceptance runs, each as its own project so a running `lavin` stack is
// untouched: AT-12's offline project (T-333) and AT-19's source and restored projects (T-414). The
// project (name, files, profiles) travels in the COMPOSE_* variables of the run's environment
// (loaded from .env, plus per-run engine secrets); nothing here prints a value.
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';

export interface Project {
  name: string;
  files: string[];
  profiles: string[];
}

/** AT-12: the base stack plus the offline overlay, with the engines AT-12 uses; services are always
 * named, so nothing else starts. */
export const OFFLINE: Project = {
  name: 'lavin-offline',
  files: ['infra/compose/docker-compose.yml', 'infra/compose/docker-compose.offline.yml'],
  profiles: ['core', 'crm', 'bpm', 'ai', 'offline'],
};

/**
 * Engine-local secrets an install may not have set; a throwaway stack derives its own from a
 * secret it already has (stable across reruns and across AT-19's two projects: Flowable stores its
 * admin at first start), never written to disk.
 */
const RUN_SECRETS = [
  'FLOWABLE_REST_PASSWORD',
  'CORTEZA_JWT_SECRET',
  'KEYCLOAK_ADMIN_API_CLIENT_SECRET',
];

export type Env = Record<string, string | undefined>;

/** The variables that make `docker compose` act on `project` only. */
export function projectVars(project: Project): Env {
  return {
    COMPOSE_PROJECT_NAME: project.name,
    COMPOSE_PATH_SEPARATOR: ',',
    COMPOSE_FILE: project.files.join(','),
    COMPOSE_PROFILES: project.profiles.join(','),
  };
}

export function runEnv(base: Env, project: Project = OFFLINE): Env {
  const env = { ...base };
  const key = String(base['POSTGRES_SUPERUSER_PASSWORD']);
  for (const name of RUN_SECRETS) {
    env[name] ||= createHmac('sha256', key).update(`at12:${name}`).digest('hex');
  }
  return { ...env, ...projectVars(project) };
}

export interface Outcome {
  status: number;
  stdout: string;
  stderr: string;
}

/** Runs `docker compose <args>` in the run's project; `show` streams its output instead of
 * capturing it. */
export function compose(env: Env, args: string[], show = false): Outcome {
  const result = spawnSync('docker', ['compose', ...args], {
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
