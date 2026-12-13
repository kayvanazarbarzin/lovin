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
  intake: RecordingIntakeDeps | null;
  retention: { pool: pg.Pool; store: ObjectStore } | null;
}

export async function meetingRecordingJobs(
  config: WorkerConfig,
  lavin: pg.Pool,
  files: FileServices | null,
): Promise<MeetingRecordingJobs> {
  if (!files) return { intake: null, retention: null };
  const retention = { pool: lavin, store: files.store };
  if (!config.meetRecordingsDir || !config.kekFile) return { intake: null, retention };
  const kek = await loadKek(config.kekFile);
  const directory = config.meetRecordingsDir;
  return { intake: { pool: lavin, store: files.store, kek, directory }, retention };
}

export function meetingRecordings(jobs: MeetingRecordingJobs, health: Health): Running[] {
  const running: Running[] = [];
  const { intake, retention } = jobs;
  if (intake)
    running.push(
      startLoop({
        step: () => collectMeetingRecordings(intake),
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
