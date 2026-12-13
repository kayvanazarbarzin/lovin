// Meeting recordings from Jibri (T-543, ADR-007 implementation note), run by apps/worker. Jibri
// writes each recording into `<directory>/<session>/<room>_<time>.mp4`; its finalize script
// (infra/compose/jibri/finalize.sh) then marks the folder `lavin-finalized`. Each marked folder's
// MP4s are copied into the object store sealed (streamed: recordings are large) with the tenant's
// retention, and the folder is deleted, so no unencrypted copy stays on disk. A folder whose room
// is not a Lavin meeting is marked `lavin-unmatched` and left for an operator. Stored whatever
// the flag says: the flag decides who may start a recording, not whether a made one is kept.
import { createHash, randomUUID, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SEALED_STREAM_OVERHEAD, sealStream, type ObjectStore } from '@lavin/files';
import { readMeetingRecordingDays, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';

export interface RecordingIntakeDeps {
  pool: Pool;
  store: ObjectStore;
  kek: Kek;
  /** Jibri's recordings directory, mounted read-write (folders are deleted after the copy). */
  directory: string;
}

const FINALIZED = 'lavin-finalized';
const UNMATCHED = 'lavin-unmatched';
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
// Jibri names a file `<room>_<yyyy-MM-dd-HH-mm-ss>.mp4`; Lavin room names are lowercase hex.
const FILE = /^([a-z0-9]{16,64})_[0-9-]{1,40}\.mp4$/;

interface Meeting {
  id: string;
  tenant_id: string;
}

interface Recording {
  source: string;
  path: string;
  meeting: Meeting;
}

async function isFile(path: string) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

/** Session folders Jibri has finished and that were not set aside. */
async function finishedSessions(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  const finished: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SESSION.test(entry.name)) continue;
    const folder = join(directory, entry.name);
    if ((await isFile(join(folder, FINALIZED))) && !(await isFile(join(folder, UNMATCHED))))
      finished.push(entry.name);
  }
  return finished.sort();
}

async function meetingOf(pool: Pool, room: string) {
  const { rows } = await pool.query<Meeting>(
    'SELECT id, tenant_id FROM meet.meeting WHERE room_name = $1',
    [room],
  );
  return rows[0];
}

/** The session's recordings, or null when one of them names a room that is no Lavin meeting. */
async function recordingsOf(deps: RecordingIntakeDeps, session: string) {
  const folder = join(deps.directory, session);
  const found: Recording[] = [];
  for (const name of (await readdir(folder)).sort()) {
    const room = FILE.exec(name)?.[1];
    const path = join(folder, name);
    if (!room || !(await isFile(path))) continue;
    const meeting = await meetingOf(deps.pool, room);
    if (!meeting) return null;
    found.push({ source: `${session}/${name}`, path, meeting });
  }
  return found;
}

async function* hashed(path: string, hash: Hash) {
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    yield chunk;
  }
}

const INSERT = `
  INSERT INTO meet.recording (id, tenant_id, meeting_id, source, locator, size_bytes, sha256,
    kek_id, wrapped_dek, recorded_at, retain_until)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10::timestamptz + make_interval(days => $11))
  ON CONFLICT (source) DO NOTHING RETURNING retain_until`;

/** Seals and uploads one file, then records it with an audit row; a stored source is skipped. */
async function storeRecording(deps: RecordingIntakeDeps, recording: Recording) {
  const known = await deps.pool.query('SELECT 1 FROM meet.recording WHERE source = $1', [
    recording.source,
  ]);
  if (known.rowCount) return;
  const { meeting } = recording;
  const info = await lstat(recording.path);
  const id = randomUUID();
  const locator = `${meeting.tenant_id}/meet/recordings/${id}`;
  const hash = createHash('sha256');
  const sealed = sealStream(deps.kek, hashed(recording.path, hash), locator);
  const length = info.size + SEALED_STREAM_OVERHEAD;
  await deps.store.putStream(locator, sealed.body, { length, contentType: 'application/octet-stream' });
  const days = await readMeetingRecordingDays(deps.pool, meeting.tenant_id);
  const values = [id, meeting.tenant_id, meeting.id, recording.source, locator, info.size];
  const key = [hash.digest('hex'), sealed.kekId, sealed.wrappedKey, info.mtime, days];
  const stored = await transaction(deps.pool, async (tx) => {
    const { rows } = await tx.query<{ retain_until: Date }>(INSERT, [...values, ...key]);
    const row = rows[0];
    if (row) await audited(tx, { id, meeting, size: info.size, retainUntil: row.retain_until });
    return row !== undefined;
  });
  // Another worker stored the same file first: drop this copy.
  if (!stored) await deps.store.remove(locator);
}

async function audited(
  tx: Parameters<typeof writeAudit>[0],
  input: { id: string; meeting: Meeting; size: number; retainUntil: Date },
) {
  await writeAudit(tx, {
    tenant_id: input.meeting.tenant_id,
    actor_type: 'system',
    actor_id: 'meeting-recordings',
    action: 'meeting.recording.stored',
    entity_type: 'meeting.recording',
    entity_id: input.id,
    changes: {
      meeting_id: input.meeting.id,
      size_bytes: input.size,
      retain_until: input.retainUntil.toISOString(),
    },
    outcome: 'success',
    correlation_id: randomUUID(),
  });
}

async function takeSession(deps: RecordingIntakeDeps, session: string) {
  const folder = join(deps.directory, session);
  const recordings = await recordingsOf(deps, session);
  if (!recordings) {
    await writeFile(join(folder, UNMATCHED), '');
    return;
  }
  for (const recording of recordings) await storeRecording(deps, recording);
  await rm(folder, { recursive: true, force: true });
}

/** One pass over the finished sessions; a failed session is retried on the next pass. */
export async function collectMeetingRecordings(deps: RecordingIntakeDeps): Promise<boolean> {
  const failures: unknown[] = [];
  for (const session of await finishedSessions(deps.directory)) {
    try {
      await takeSession(deps, session);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new Error(`${failures.length} recording folder(s) not stored`, { cause: failures[0] });
  return false;
}
