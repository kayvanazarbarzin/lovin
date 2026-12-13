// Test support for call transcripts (T-522): a tenant with a PBX connection, sealed 8 kHz call
// recordings in real object storage, and a stand-in for the AI gateway's `POST /v1/transcribe`
// that checks the audio it receives (16 kHz mono PCM16 WAV) and answers the next prepared reply:
// the real speech-to-text path is `call-transcripts-stt.integration.test.ts` (`test:stt`); the
// stand-in says card, national-ID and phone numbers, which no recorded sample set does.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sealFile, type ObjectStore } from '@lavin/files';
import type { Kek } from '@lavin/settings';
import type pg from 'pg';

/** One second of a 440 Hz tone as an 8 kHz mono PCM16 WAV, as the PBX writes recordings. */
export function telephoneWav() {
  const data = Buffer.alloc(8000 * 2);
  for (let index = 0; index < 8000; index += 1)
    data.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * index) / 8000)), 2 * index);
  return monoWav(data, 8000);
}

/** A 44-byte RIFF header for mono PCM16 samples at `rate`. */
export function monoWav(data: Buffer, rate: number) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** A template role (tests only) holding cti.recording.view with the given default scope. */
export async function viewRole(pool: pg.Pool, key: string, scope: 'tenant' | 'own') {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO auth.role (tenant_id, key, name_fa, is_template) VALUES (NULL, $1, $1, true)
     RETURNING id`,
    [key],
  );
  await pool.query(
    `INSERT INTO auth.role_permission (role_id, permission_key, effect, default_scope)
     VALUES ($1, 'cti.recording.view', 'allow', $2)`,
    [rows[0]?.id, scope],
  );
}

export async function setting(pool: pg.Pool, tenant: string, key: string, value: unknown) {
  await pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ($1, $2, 'prod', $3, 1, 'active', $4, now())`,
    [key, tenant, JSON.stringify(value), randomUUID()],
  );
}

/** One unit with the teams `support`, `night` and `sales`. */
export async function seedTeams(pool: pg.Pool, tenant: string) {
  const unit = await pool.query<{ id: string }>(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'پشتیبانی') RETURNING id",
    [tenant],
  );
  const team = async (name: string) =>
    (
      await pool.query<{ id: string }>(
        'INSERT INTO orgs.team (tenant_id, business_unit_id, name) VALUES ($1, $2, $3) RETURNING id',
        [tenant, unit.rows[0]?.id, name],
      )
    ).rows[0]?.id ?? '';
  return { support: await team('support'), night: await team('night'), sales: await team('sales') };
}

export async function seedConnection(pool: pg.Pool, tenant: string) {
  await pool.query('INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, $2)', [
    tenant,
    tenant,
  ]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, 'PBX', 'pbx-a', 5038, false, '{from-trunk}') RETURNING id`,
    [tenant],
  );
  return rows[0]?.id ?? '';
}

export interface CallSeed {
  tenant: string;
  connection: string;
  agent: string | null;
  queue: string | null;
  /** The recorded WAV; one second of tone by default. */
  audio?: Buffer;
}

/** A finished call with a sealed recording in the store; returns the recording id. */
export async function sealedRecording(
  deps: { pool: pg.Pool; store: ObjectStore; kek: Kek },
  call: CallSeed,
) {
  const { rows } = await deps.pool.query<{ id: string }>(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, queue, agent_user_id,
       started_at, ended_at) VALUES ($1, $2, $3, 'inbound', $4, $5, now() - interval '5 minutes', now())
     RETURNING id`,
    [
      call.tenant,
      call.connection,
      `${Date.now()}.${randomBytes(2).readUInt16BE()}`,
      call.queue,
      call.agent,
    ],
  );
  const id = randomUUID();
  const locator = `${call.tenant}/recordings/${id}`;
  const sealed = sealFile(deps.kek, call.audio ?? telephoneWav(), locator);
  await deps.store.put(locator, sealed.body, 'application/octet-stream');
  await deps.pool.query(
    `INSERT INTO call.recording (id, tenant_id, call_id, storage, locator, retain_until, kek_id,
       wrapped_dek) VALUES ($1, $2, $3, 'object_store', $4, now() + interval '180 days', $5, $6)`,
    [id, call.tenant, rows[0]?.id, locator, sealed.kekId, sealed.wrappedKey],
  );
  return id;
}

export interface GatewayReply {
  status: number;
  body: Record<string, unknown>;
}

export interface FakeGateway {
  url: string;
  /** Replies answered in order; then 503. */
  replies: GatewayReply[];
  /** The format of every WAV received. */
  received: { rate: number; channels: number; bits: number }[];
  close: () => Promise<void>;
}

export async function fakeTranscribeGateway(): Promise<FakeGateway> {
  const state = { replies: [] as GatewayReply[], received: [] as FakeGateway['received'] };
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const wav = Buffer.concat(chunks);
      state.received.push({
        rate: wav.readUInt32LE(24),
        channels: wav.readUInt16LE(22),
        bits: wav.readUInt16LE(34),
      });
      const reply = state.replies.shift() ?? { status: 503, body: { code: 'UNAVAILABLE' } };
      response.writeHead(reply.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get replies() {
      return state.replies;
    },
    received: state.received,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
