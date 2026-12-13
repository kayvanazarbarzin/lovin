// T-417 KEK rotation drill: secrets of two tenants and a sealed recording key move from the old
// KEK to a new one in one transaction; the old KEK no longer opens anything, fingerprints come
// from the new KEK, the audio body is untouched, every tenant's audit trail has the rotation, and
// a row wrapped by an unknown KEK aborts the whole rotation. T-543: a streamed meeting recording's
// key moves too.
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { openFile, openStream, sealFile, sealStream } from '@lavin/files';
import { fingerprintOf, kekFromBytes, readSecret, storeSecret } from '@lavin/settings';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rotateKek } from './kek-rotation.ts';
import { startMigratedDatabase } from './test-support/database.ts';

disableRyukOnWindows();
let db: Awaited<ReturnType<typeof startMigratedDatabase>>;
const [first, second] = [randomUUID(), randomUUID()];
const tenants = [first, second];
const oldKek = kekFromBytes(randomBytes(32));
const newKek = kekFromBytes(randomBytes(32));
const otherKek = kekFromBytes(randomBytes(32));
const audio = Buffer.from('RIFF sweep audio');
const locator = `${first}/call/recording.wav`;
const video = Buffer.from('ftypmp42 ویدئوی جلسه');
const videoLocator = `${first}/meet/recordings/one`;
let sealedBody: Buffer;
let sealedVideo: Buffer;

async function seedRecording(tenant: string) {
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO call.pbx_connection (tenant_id, name, host, port) VALUES ($1, 'pbx', 'pbx', 5038)
     RETURNING id`,
    [tenant],
  );
  const call = await db.pool.query<{ id: string }>(
    `INSERT INTO call.call (tenant_id, connection_id, linkedid, direction, started_at)
     VALUES ($1, $2, 'k.1', 'inbound', now()) RETURNING id`,
    [tenant, rows[0]?.id],
  );
  const sealed = sealFile(oldKek, audio, locator);
  sealedBody = sealed.body;
  await db.pool.query(
    `INSERT INTO call.recording (tenant_id, call_id, storage, locator, retain_until, kek_id, wrapped_dek)
     VALUES ($1, $2, 'object_store', $3, now() + interval '1 day', $4, $5)`,
    [tenant, call.rows[0]?.id, locator, sealed.kekId, sealed.wrappedKey],
  );
}

async function seedMeetingRecording(tenant: string) {
  const person = await db.pool.query<{ id: string }>(
    `INSERT INTO orgs.user_profile (tenant_id, keycloak_sub, username, display_name, source)
     VALUES ($1, $2, 'organiser', 'برگزارکننده', 'local') RETURNING id`,
    [tenant, randomUUID()],
  );
  const meeting = await db.pool.query<{ id: string }>(
    `INSERT INTO meet.meeting (tenant_id, room_name, title, related_type, related_id, created_by,
       starts_at, ends_at)
     VALUES ($1, 'kekrotation000001', 'جلسه', 'lead', $2, $3, now(), now() + interval '1 hour')
     RETURNING id`,
    [tenant, randomUUID(), person.rows[0]?.id],
  );
  const sealed = sealStream(oldKek, Readable.from([video]), videoLocator);
  sealedVideo = await buffer(sealed.body);
  await db.pool.query(
    `INSERT INTO meet.recording (tenant_id, meeting_id, source, locator, size_bytes, sha256,
       kek_id, wrapped_dek, recorded_at, retain_until)
     VALUES ($1, $2, 's/one.mp4', $3, $4, $5, $6, $7, now(), now() + interval '1 day')`,
    [
      tenant,
      meeting.rows[0]?.id,
      videoLocator,
      video.length,
      '0'.repeat(64),
      sealed.kekId,
      sealed.wrappedKey,
    ],
  );
}

beforeAll(async () => {
  db = await startMigratedDatabase(4);
  for (const tenant of tenants) {
    await db.pool.query("INSERT INTO orgs.tenant (id, slug, name) VALUES ($1, $2, 'ت')", [
      tenant,
      `kek-${tenant.slice(0, 8)}`,
    ]);
    await storeSecret(
      db.pool,
      oldKek,
      { tenantId: tenant, name: 'channels.bale' },
      `token-${tenant}`,
    );
  }
  await seedRecording(first);
  await seedMeetingRecording(first);
}, 600_000);

afterAll(async () => {
  await db?.pool.end();
  await db?.database.container.stop();
});

describe('KEK rotation (T-417 drill)', () => {
  it('re-wraps every secret and recording key and audits it per tenant', async () => {
    expect(await rotateKek(db.pool, oldKek, newKek)).toEqual({
      secrets: 2,
      recordings: 1,
      meetingRecordings: 1,
    });
    for (const tenant of tenants) {
      const address = { tenantId: tenant, name: 'channels.bale' };
      expect(await readSecret(db.pool, newKek, address)).toBe(`token-${tenant}`);
      await expect(readSecret(db.pool, oldKek, address)).rejects.toThrow('another KEK');
      const { rows } = await db.pool.query<{ fingerprint: string }>(
        'SELECT fingerprint FROM conf.secret_ref WHERE tenant_id = $1',
        [tenant],
      );
      expect(rows[0]?.fingerprint).toBe(fingerprintOf(newKek, address, `token-${tenant}`));
    }
    const { rows } = await db.pool.query<{ kek_id: string; wrapped_dek: Buffer }>(
      'SELECT kek_id, wrapped_dek FROM call.recording',
    );
    const [row] = rows;
    if (!row) throw new Error('the recording row is missing');
    const sealed = { body: sealedBody, wrappedKey: row.wrapped_dek, kekId: row.kek_id };
    expect(openFile(newKek, sealed, locator)).toEqual(audio);
    const meet = await db.pool.query<{ kek_id: string; wrapped_dek: Buffer }>(
      'SELECT kek_id, wrapped_dek FROM meet.recording',
    );
    const key = meet.rows[0];
    if (!key) throw new Error('the meeting recording row is missing');
    const body = Readable.from([sealedVideo]);
    const opened = openStream(
      newKek,
      { body, wrappedKey: key.wrapped_dek, kekId: key.kek_id },
      videoLocator,
    );
    expect(await buffer(opened)).toEqual(video);
    const audited = await db.pool.query(
      "SELECT tenant_id FROM logs.audit_event WHERE action = 'admin.kek.rotated'",
    );
    expect(audited.rowCount).toBe(2);
  });

  it('refuses the current KEK as the new one and stops on a row of an unknown KEK', async () => {
    await expect(rotateKek(db.pool, newKek, newKek)).rejects.toThrow('equals the current');
    const stranger = { tenantId: second, name: 'mail.smtp' };
    await storeSecret(db.pool, otherKek, stranger, 'smtp-password');
    await expect(rotateKek(db.pool, newKek, oldKek)).rejects.toThrow('another KEK');
    // Nothing moved: the first tenant's secret still opens with the new KEK.
    const address = { tenantId: first, name: 'channels.bale' };
    expect(await readSecret(db.pool, newKek, address)).toBe(`token-${first}`);
  });
});
