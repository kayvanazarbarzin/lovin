// Supervisor page view model (T-520 queue status, T-521 monitor): the API shapes the page reads.
export const MONITOR_MODES = ['listen', 'whisper', 'barge'] as const;
export type MonitorMode = (typeof MONITOR_MODES)[number];

export interface ActiveCall {
  id: string;
  direction: string;
  extension: string;
  agent_user_id: string;
  agent_name: string;
  started_at: string;
  answered_at: string | null;
}

export interface CallQueue {
  id: string;
  name: string;
  skill: string;
  sync_status: 'pending' | 'synced' | 'failed';
  error: string | null;
  waiting: number | null;
  observed: { name: string; status: string; paused: boolean }[] | null;
  observed_at: string | null;
}

/** Members the PBX reported for a queue, by member name. */
export const memberNames = (queue: CallQueue) =>
  (queue.observed ?? []).map((member) => member.name).join('، ');
