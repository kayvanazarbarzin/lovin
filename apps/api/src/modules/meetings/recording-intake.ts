// Meeting recordings from Jibri (T-543, ADR-007 implementation note), run by apps/worker. Jibri
// writes each recording into `<directory>/<session>/<room>_<time>.mp4`; its finalize script
// (infra/compose/jibri/finalize.sh) then marks the folder `lavin-finalized`. Each marked folder's
// MP4s are copied into the object store sealed (streamed: recordings are large) with the tenant's
// retention, and the folder is deleted, so no unencrypted copy stays on disk. A folder with an MP4
// that is not a plain file named for a Lavin meeting's room is marked `lavin-unmatched` and left
// for an operator. The folder is written by the Jibri container, so no link in it is followed.
// Stored whatever the flag says: the flag decides who may start a recording, not whether a made
// one is kept.
import { createHash, randomUUID, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rm, writeFile } from 'node:fs/promises';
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
// Windows has no O_NOFOLLOW; there lstat already refuses links before the file is opened.
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

interface Meeting {
  id: string;
  tenant_id: string;
}

interface Recording {
  source: string;
  path: string;
  meeting: Meeting;
}

/** What the path itself is (a link is not followed), or null when nothing is there. */
async function entry(path: string) {
  try {
    return await lstat(path);
  } catch {
    return null;
  }
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** Session folders Jibri has finished and that were not set aside; none before Jibri first ran. */
async function finishedSessions(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  });
  const finished: string[] = [];
  for (const item of entries) {
    if (!item.isDirectory() || !SESSION.test(item.name)) continue;
    const folder = join(directory, item.name);
    const done = (await entry(join(folder, FINALIZED)))?.isFile() === true;
    if (done && !(await entry(join(folder, UNMATCHED)))) finished.push(item.name);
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

/** The session's recordings, or null when an MP4 in it is not a plain file of a Lavin room. */
async function recordingsOf(deps: RecordingIntakeDeps, session: string) {
  const folder = join(deps.directory, session);
  const found: Recording[] = [];
  for (const name of (await readdir(folder)).sort()) {
    if (!name.toLowerCase().endsWith('.mp4')) continue;
    const room = FILE.exec(name)?.[1];
    const path = join(folder, name);
    if (!room || (await entry(path))?.isFile() !== true) return null;
    const meeting = await meetingOf(deps.pool, room);
    if (!meeting) return null;
    found.push({ source: `${session}/${name}`, path, meeting });
  }
  return found;
}

async function* hashed(source: AsyncIterable<Buffer>, hash: Hash) {
  for await (const chunk of source) {
    hash.update(chunk);
    yield chunk;
  }
}

interface Upload {
  id: string;
  locator: string;
  size: number;
  recordedAt: Date;
  sha256: string;
  kekId: string;
  wrappedKey: Buffer;
}

/** Seals the file into the object store, read through one handle that never follows a link. */
async function upload(deps: RecordingIntakeDeps, recording: Recording): Promise<Upload> {
  const handle = await open(recording.path, NO_FOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`recording ${recording.source} is not a plain file`);
    const id = randomUUID();
    const locator = `${recording.meeting.tenant_id}/meet/recordings/${id}`;
    const hash = createHash('sha256');
    const plaintext = hashed(handle.createReadStream({ autoClose: false }), hash);
    const sealed = sealStream(deps.kek, plaintext, locator);
    const length = info.size + SEALED_STREAM_OVERHEAD;
    await deps.store.putStream(locator, sealed.body, {
      length,
      contentType: 'application/octet-stream',
    });
    const { kekId, wrappedKey } = sealed;
    const sha256 = hash.digest('hex');
    return { id, locator, size: info.size, recordedAt: info.mtime, sha256, kekId, wrappedKey };
  } finally {
    await handle.close();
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
  const days = await readMeetingRecordingDays(deps.pool, meeting.tenant_id);
  const file = await upload(deps, recording);
  const values = [file.id, meeting.tenant_id, meeting.id, recording.source, file.locator];
  const key = [file.size, file.sha256, file.kekId, file.wrappedKey, file.recordedAt, days];
  let stored = false;
  try {
    stored = await transaction(deps.pool, async (tx) => {
      const { rows } = await tx.query<{ retain_until: Date }>(INSERT, [...values, ...key]);
      const row = rows[0];
      if (!row) return false;
      await audited(tx, { id: file.id, meeting, size: file.size, retainUntil: row.retain_until });
      return true;
    });
  } finally {
    // Not recorded (another worker stored this file first, or the insert failed): no orphan copy.
    if (!stored) await deps.store.remove(file.locator);
  }
}

interface AuditFact {
  id: string;
  meeting: Meeting;
  size: number;
  retainUntil: Date;
}

async function audited(tx: Parameters<typeof writeAudit>[0], input: AuditFact) {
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
    // `wx` creates the marker and never follows a link left in its place (EEXIST: set aside).
    await writeFile(join(folder, UNMATCHED), '', { flag: 'wx' }).catch((error: unknown) => {
      if (errorCode(error) !== 'EEXIST') throw error;
    });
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
