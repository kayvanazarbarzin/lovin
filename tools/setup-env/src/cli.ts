// `pnpm setup:env --host <name>` (T-353): writes `.env` and the KEK file once, from the repo root.
// Never overwrites either (a new KEK would make every stored secret unreadable) and prints only the
// names of the generated variables.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateEnv, isHostName } from './generate.ts';

const { values } = parseArgs({ options: { host: { type: 'string', default: 'localhost' } } });
const host = values.host.trim().toLowerCase();
const root = process.cwd();
const envPath = resolve(root, '.env');

function fail(message: string): never {
  console.error(`setup:env: ${message}`);
  process.exit(1);
}

if (!isHostName(host)) fail(`"${host}" is not a host name (letters, digits, dots, hyphens)`);
if (existsSync(envPath)) fail('.env already exists; it is written once and never overwritten');

const env = generateEnv(readFileSync(resolve(root, 'env.example'), 'utf8'), host);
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
