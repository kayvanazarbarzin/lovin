// @integration — T-218 recording copies on a migrated database and real SeaweedFS: a recording the
// PBX wrote into the mounted folder for an ended call becomes a reference with the tenant's
// retention (default 180 days) and then a sealed copy in the object store (the stored bytes are
// not the audio; the KEK opens them); a second pass adds nothing; linkedids that could leave the
// folder are ignored; a reference whose PBX file disappeared before the copy is marked deleted.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { objectStore, openFile, type ObjectStore } from '@lavin/files';
import { kekFromBytes } from '@lavin/settings';
import {
  disableRyukOnWindows,
  MIGRATIONS_DIR,
  startLavinDatabase,
  startSeaweed,
  withClient,
  type LavinDatabase,
  type StartedSeaweed,
} from '@lavin/test-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../../tools/db-migrate/src/index.ts';
import { collectRecordings, type RecordingCopier } from './index.ts';

disableRyukOnWindows();
const tenant = randomUUID();
const kek = kekFromBytes(randomBytes(32));
const AUDIO = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ضبط تماس');
let database: LavinDatabase;
let seaweed: StartedSeaweed;
let pool: pg.Pool;
let store: ObjectStore;
let directory: string;
let connectionId: string;
let copier: RecordingCopier;

async function endedCall(linkedid: string) {
  const { rows } = await pool.query<{ id: string; started_at: Date }>(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, started_at, ended_at)
     VALUES ($1, $2, $3, 'inbound', now() - interval '2 minutes', now() - interval '10 seconds')
     RETURNING id, started_at`,
    [tenant, connectionId, linkedid],
  );
  const row = rows[0];
  if (!row) throw new Error('call not stored');
  return row;
}

const recordingsOf = async (callId: string) =>
  (
    await pool.query(
      `SELECT id, storage, locator, sha256, kek_id, wrapped_dek, retain_until, deleted_at
         FROM call.recording WHERE call_id = $1`,
      [callId],
    )
  ).rows;

beforeAll(async () => {
  [database, seaweed] = await Promise.all([startLavinDatabase(), startSeaweed()]);
  await withClient(database.migrator, (client) => migrate(client, MIGRATIONS_DIR));
  pool = new pg.Pool({ ...database.app, max: 3 });
  store = objectStore({ ...seaweed, bucket: 'lavin' });
  await store.ensureBucket();
  directory = await mkdtemp(join(tmpdir(), 'lavin-recordings-'));
  await pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, 'rec', 'Rec')", [tenant]);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port, tls, inbound_contexts)
     VALUES ($1, 'PBX', 'pbx-a', 5038, false, '{from-trunk}') RETURNING id`,
    [tenant],
  );
  connectionId = rows[0]?.id ?? '';
  await mkdir(join(directory, connectionId));
  copier = { pool, store, kek, directory, settleMs: 0 };
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await Promise.all([database?.container.stop(), seaweed?.stop()]);
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('T-218 recording copies', () => {
  it('references an ended call recording and stores only a sealed copy', async () => {
    const call = await endedCall('1733000000.42');
    const silent = await endedCall('1733000000.43');
    await writeFile(join(directory, connectionId, '1733000000.42.wav'), AUDIO);
    await collectRecordings(copier);
    await collectRecordings(copier);

    const [recording, ...others] = await recordingsOf(call.id);
    expect(others).toEqual([]);
    expect(await recordingsOf(silent.id)).toEqual([]);
    expect(recording).toMatchObject({
      storage: 'object_store',
      locator: `${tenant}/recordings/${recording.id}`,
      kek_id: kek.id,
      deleted_at: null,
    });
    const days = (recording.retain_until.getTime() - call.started_at.getTime()) / 86_400_000;
    expect(days).toBe(180);
    const stored = await store.get(recording.locator);
    expect(stored.includes(AUDIO)).toBe(false);
    const sealed = { body: stored, wrappedKey: recording.wrapped_dek, kekId: recording.kek_id };
    expect(openFile(kek, sealed, recording.locator).equals(AUDIO)).toBe(true);
  });

  it('takes the file of a dialed call, whose linkedid is the dial request id (T-606)', async () => {
    const requestId = randomUUID();
    const call = await endedCall(requestId);
    await writeFile(join(directory, connectionId, `${requestId}.wav`), AUDIO);
    await collectRecordings(copier);
    expect(await recordingsOf(call.id)).toMatchObject([{ storage: 'object_store' }]);
  });

  it('ignores linkedids that could leave the folder', async () => {
    const names = ['1733000000.44', randomUUID()];
    for (const name of names) await writeFile(join(directory, `${name}.wav`), AUDIO);
    const calls = await Promise.all(names.map((name) => endedCall(`../${name}`)));
    await collectRecordings(copier);
    for (const call of calls) expect(await recordingsOf(call.id)).toEqual([]);
  });

  it('marks a reference deleted when its PBX file is gone before the copy', async () => {
    const call = await endedCall('1733000000.45');
    await pool.query(
      `INSERT INTO call.recording (tenant_id, call_id, storage, locator, retain_until)
       VALUES ($1, $2, 'pbx', $3, now() + interval '1 day')`,
      [tenant, call.id, `${connectionId}/1733000000.45.wav`],
    );
    await collectRecordings(copier);
    const [recording] = await recordingsOf(call.id);
    expect(recording).toMatchObject({ storage: 'pbx' });
    expect(recording.deleted_at).toBeInstanceOf(Date);
  });
});
