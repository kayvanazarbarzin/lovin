// T-417 KEK rotation drill: secrets of two tenants and a sealed recording key move from the old
// KEK to a new one in one transaction; the old KEK no longer opens anything, fingerprints come
// from the new KEK, the audio body is untouched, every tenant's audit trail has the rotation, and
// a row wrapped by an unknown KEK aborts the whole rotation.
import { randomBytes, randomUUID } from 'node:crypto';
import { openFile, sealFile } from '@lavin/files';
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
let sealedBody: Buffer;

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
}, 600_000);

afterAll(async () => {
  await db?.pool.end();
  await db?.database.container.stop();
});

describe('KEK rotation (T-417 drill)', () => {
  it('re-wraps every secret and recording key and audits it per tenant', async () => {
    expect(await rotateKek(db.pool, oldKek, newKek)).toEqual({ secrets: 2, recordings: 1 });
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
