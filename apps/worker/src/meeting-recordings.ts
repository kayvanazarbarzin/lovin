// Meeting recordings (T-543): copies Jibri's finished recordings from MEET_RECORDINGS_DIR into
// the object store, sealed (needs object storage and the KEK), and removes the stored copies past
// retention (needs object storage only).
import {
  collectMeetingRecordings,
  purgeExpiredMeetingRecordings,
  type RecordingIntakeDeps,
} from '@lavin/api';
import type { Running } from '@lavin/events';
import type { FileServices, ObjectStore } from '@lavin/files';
import { loadKek } from '@lavin/settings';
import type pg from 'pg';
import type { WorkerConfig } from './config.ts';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const INTAKE_IDLE_MS = 30_000;
const RETENTION_IDLE_MS = 60 * 60_000;

export interface MeetingRecordingJobs {
  /** The intake, or why it cannot run although MEET_RECORDINGS_DIR is set (a failing job). */
  intake: RecordingIntakeDeps | string | null;
  retention: { pool: pg.Pool; store: ObjectStore } | null;
}

// Recordings Jibri writes would stay unencrypted on disk: say so on the health endpoint.
const MISCONFIGURED =
  'MEET_RECORDINGS_DIR is set but object storage or LAVIN_KEK_FILE is not: recordings are not taken in';

export async function meetingRecordingJobs(
  config: WorkerConfig,
  lavin: pg.Pool,
  files: FileServices | null,
): Promise<MeetingRecordingJobs> {
  const directory = config.meetRecordingsDir;
  if (!files) return { intake: directory ? MISCONFIGURED : null, retention: null };
  const retention = { pool: lavin, store: files.store };
  if (!directory) return { intake: null, retention };
  if (!config.kekFile) return { intake: MISCONFIGURED, retention };
  const kek = await loadKek(config.kekFile);
  return { intake: { pool: lavin, store: files.store, kek, directory }, retention };
}

const intakeStep = (intake: RecordingIntakeDeps | string) =>
  typeof intake === 'string'
    ? () => Promise.reject(new Error(intake))
    : () => collectMeetingRecordings(intake);

export function meetingRecordings(jobs: MeetingRecordingJobs, health: Health): Running[] {
  const running: Running[] = [];
  const { intake, retention } = jobs;
  if (intake)
    running.push(
      startLoop({
        step: intakeStep(intake),
        idleMs: INTAKE_IDLE_MS,
        report: health.reporter('meeting-recordings'),
      }),
    );
  if (retention)
    running.push(
      startLoop({
        step: () => purgeExpiredMeetingRecordings(retention),
        idleMs: RETENTION_IDLE_MS,
        report: health.reporter('meeting-recording-retention'),
      }),
    );
  return running;
}
