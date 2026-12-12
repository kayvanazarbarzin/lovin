'use server';
// BFF action of the supervisor page (T-521): asks to listen, whisper or barge into a live call.
// The API checks the permission, the call's team and the feature flag; this only checks the id.
import { MONITOR_MODES, type MonitorMode } from '../../../../features/cti/supervisor-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

export async function startMonitor(
  callId: string,
  mode: MonitorMode,
): Promise<Outcome<{ id: string; status: string }>> {
  if (!UUID.test(callId) || !MONITOR_MODES.includes(mode))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return callApi(`/cti/calls/${callId}/monitor`, post({ mode }));
}
