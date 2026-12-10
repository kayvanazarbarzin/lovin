// The two compose projects of AT-19 (T-414) and what the runner does in them: SQL as the database
// superuser inside the postgres container (heartbeat, run log, WAL position), and the scenario
// (`at-19.ts`) inside the API container. Captured output only; nothing secret is printed.
import { compose, must, runEnv, type Env, type Project } from './compose.ts';

const FILES = [
  'infra/compose/docker-compose.yml',
  'infra/compose/docker-compose.offline.yml',
  'infra/compose/docker-compose.at19.yml',
];
const PROFILES = ['core', 'crm', 'bpm', 'offline'];
export const SOURCE: Project = {
  name: 'lavin-at19-source',
  files: FILES,
  profiles: [...PROFILES, 'backup'],
};
export const RESTORED: Project = {
  name: 'lavin-at19-restored',
  files: FILES,
  profiles: [...PROFILES, 'restore'],
};
export const ENGINES = [
  'postgres',
  'valkey',
  'nats',
  'seaweedfs',
  'keycloak',
  'corteza',
  'flowable',
];
export const SERVICES = ['api', 'worker'];
/** The shared repository volume (docker-compose.at19.yml) and the run's own backup key. */
export const BACKUP_VOLUME = 'lavin-at19-backups';
export const KEY_FILE = '.secrets/at19-backup.key';
export const SCENARIO = 'tools/acceptance/src/at-19.ts';

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The project's environment; the key path is relative to infra/compose, like the default. */
export function projectEnv(project: Project, extra: Env = {}): Env {
  return { ...runEnv(process.env, project), BACKUP_KEY_FILE: `../../${KEY_FILE}`, ...extra };
}

/** One query as `postgres` over the server's socket; the single value or rows, `|`-separated. */
export function sql(env: Env, query: string) {
  const args = ['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'lavin', '-Atc', query];
  return must(env, 'psql', args).stdout.trim();
}

/** A timestamptz expression as epoch milliseconds (0 when null). */
export const epochMs = (env: Env, expression: string) =>
  Math.round(Number(sql(env, `SELECT coalesce(extract(epoch FROM ${expression}), 0)`)) * 1000);

/** `node at-19.ts <command>` in the API container with `vars` passed through by name. */
export function scenario(env: Env, command: string, vars: Env = {}) {
  const names = ['LAVIN_DB_PASSWORD', 'KEYCLOAK_ADMIN_USER', 'KEYCLOAK_ADMIN_PASSWORD'];
  const passed = [...names, ...Object.keys(vars)].flatMap((name) => ['-e', name]);
  const run = compose({ ...env, ...vars }, [
    'exec',
    '-T',
    ...passed,
    'api',
    'node',
    SCENARIO,
    command,
  ]);
  return { ...run, line: (tag: string) => resultLine(run.stdout, tag) };
}

function resultLine(stdout: string, tag: string): unknown {
  const line = stdout.split('\n').find((text) => text.startsWith(`${tag} `));
  return line ? JSON.parse(line.slice(tag.length + 1)) : null;
}
