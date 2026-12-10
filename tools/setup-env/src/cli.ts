// `pnpm setup:env --host <name>` (T-353): writes `.env` and the KEK file once, from the repo root.
// Never overwrites either (a new KEK would make every stored secret unreadable) and prints only the
// names of the generated variables. `pnpm setup:env --upgrade` (T-419), after pulling a new version:
// appends to `.env` only the variables env.example added since; existing lines and the KEK stay.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateEnv, isHostName, missingEnv } from './generate.ts';

const { values } = parseArgs({
  options: { host: { type: 'string', default: 'localhost' }, upgrade: { type: 'boolean' } },
});
const root = process.cwd();
const envPath = resolve(root, '.env');
const template = readFileSync(resolve(root, 'env.example'), 'utf8');

function fail(message: string): never {
  console.error(`setup:env: ${message}`);
  process.exit(1);
}

function upgrade() {
  if (!existsSync(envPath)) fail('.env does not exist; install with pnpm setup:env --host <name>');
  const { content, added } = missingEnv(template, readFileSync(envPath, 'utf8'));
  if (added.length === 0) return console.log('.env already has every variable of env.example.');
  const stamp = new Date().toISOString().slice(0, 10);
  appendFileSync(envPath, `\n# Added by: pnpm setup:env --upgrade (${stamp})\n${content}\n`);
  console.log(`Added ${added.length} variables to .env: ${added.join(', ')}`);
}

function install() {
  const host = values.host.trim().toLowerCase();
  if (!isHostName(host)) fail(`"${host}" is not a host name (letters, digits, dots, hyphens)`);
  if (existsSync(envPath))
    fail('.env already exists; after an update run pnpm setup:env --upgrade');
  const env = generateEnv(template, host);
  const kekFile = /^LAVIN_KEK_FILE=(.+)$/m.exec(env.content)?.[1]?.trim();
  if (!kekFile) fail('env.example has no LAVIN_KEK_FILE');
  const kekPath = resolve(root, kekFile);
  if (existsSync(kekPath)) fail(`${kekFile} already exists; a new key would orphan stored secrets`);
  mkdirSync(dirname(kekPath), { recursive: true, mode: 0o700 });
  writeFileSync(kekPath, `${randomBytes(32).toString('base64')}\n`, { flag: 'wx', mode: 0o600 });
  writeFileSync(envPath, env.content, { flag: 'wx', mode: 0o600 });
  console.log(`Wrote .env for host ${host} and the key file ${kekFile}.`);
  console.log(`Generated ${env.generated.length} values: ${env.generated.join(', ')}`);
  console.log('Next: pnpm stack:up && pnpm db:migrate && pnpm authz:seed && pnpm org:install');
}

if (values.upgrade) upgrade();
else install();
