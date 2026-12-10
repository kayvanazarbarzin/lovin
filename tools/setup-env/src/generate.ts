// Install-time `.env` (T-353): env.example with every empty bootstrap secret filled by a random
// value, a new tenant id, and the installation's host in the browser-facing URLs; on an upgrade
// (T-419) only the variables a newer env.example added. Pure, so it is tested without the disk;
// cli.ts writes the files and prints only variable names.
import { randomBytes, randomUUID } from 'node:crypto';

/** Empty variables that get a random value: passwords, client secrets, keys and tokens. */
const SECRET = /(PASSWORD|SECRET|_KEY|_TOKEN)$/;
/** Test fixtures are not product settings. The AD bind password does get a random placeholder:
 *  compose requires it although directory federation stays off until AD is configured. */
const NOT_GENERATED = /(_TEST_|^SAMBA_)/;
/** URLs a browser opens: their host becomes the installation's. */
const BROWSER_URLS = new Set(['LAVIN_WEB_URL', 'S3_PUBLIC_URL', 'JITSI_PUBLIC_URL']);
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export interface GeneratedEnv {
  content: string;
  /** Names of the variables that got a generated value (never the values). */
  generated: string[];
}

export const isHostName = (host: string) => HOST.test(host);

/** 32 URL-safe characters: fits Keycloak's password policy, SQL, YAML and URLs unquoted. */
export const randomSecret = () => randomBytes(24).toString('base64url');

/** Replaces the template's "copy me" instructions, which do not apply to a generated file. */
function header(host: string) {
  return [
    `# Written once by: pnpm setup:env --host ${host}`,
    '# Do not edit or share. Back it up with the KEK file, apart from database backups.',
    '# Everything else is set in the admin UI (docs/ops/INSTALL.md).',
  ].join('\n');
}

function withHost(url: string, host: string) {
  const parsed = new URL(url);
  parsed.hostname = host;
  return parsed.toString().replace(/\/$/, '');
}

function valueFor(name: string, value: string, host: string): string | null {
  if (value) return BROWSER_URLS.has(name) ? withHost(value, host) : null;
  if (name === 'LAVIN_TENANT_ID') return randomUUID();
  if (SECRET.test(name) && !NOT_GENERATED.test(name)) return randomSecret();
  return null;
}

/** Tokens carry the browser-facing Keycloak URL as issuer; the API must expect the same one. */
function issuerLine(content: string, host: string) {
  const port = /^KEYCLOAK_PORT=(\d+)$/m.exec(content)?.[1] ?? '8080';
  return `OIDC_ISSUER=http://${host}:${port}/realms/lavin`;
}

export function generateEnv(template: string, host: string): GeneratedEnv {
  if (!isHostName(host)) throw new Error(`invalid host name: ${host}`);
  const generated: string[] = [];
  const body = template.replace(/^(#[^\n]*\n)+/, '');
  const lines = body.split('\n').map((line) => {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match?.[1]) return line;
    const [, name, value = ''] = match;
    const next = valueFor(name, value, host);
    if (next === null) return line;
    if (!value) generated.push(name);
    return `${name}=${next}`;
  });
  let content = `${header(host)}\n${lines.join('\n')}`;
  if (host !== 'localhost')
    content = content.replace(/^# OIDC_ISSUER=.*$/m, issuerLine(content, host));
  return { content, generated };
}

export interface AddedEnv {
  /** Lines to append to the install's `.env`. */
  content: string;
  /** Names of the appended variables (never the values). */
  added: string[];
}

/** The browser-facing host the install was set up with. */
function hostOf(current: string) {
  const web = /^LAVIN_WEB_URL=(.+)$/m.exec(current)?.[1]?.trim();
  return web && URL.canParse(web) ? new URL(web).hostname : 'localhost';
}

/** Variables of a newer env.example that the install's `.env` lacks (an upgrade): secrets get a
 * random value, the rest the template's. Existing lines are never touched, and the tenant id is
 * never made up: a new one would split the installation's data from its tenant. */
export function missingEnv(template: string, current: string): AddedEnv {
  const present = new Set([...current.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]));
  const host = hostOf(current);
  const added: string[] = [];
  const lines: string[] = [];
  for (const [, name = '', value = ''] of template.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)) {
    if (present.has(name) || NOT_GENERATED.test(name) || name === 'LAVIN_TENANT_ID') continue;
    added.push(name);
    lines.push(`${name}=${valueFor(name, value, host) ?? value}`);
  }
  return { content: lines.join('\n'), added };
}
