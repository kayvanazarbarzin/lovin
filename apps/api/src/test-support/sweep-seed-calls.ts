// Security sweep (T-417): the victim tenant's call-center rows — a PBX connection, a call with its
// recording, transcript and analysis, and a scheduled call (T-591).
import type { Add, Ids, Victim } from './sweep-insert.ts';

/** A call booked by the victim's owner for tomorrow (T-591 list and cancel). */
function seedScheduledCall(add: Add, victim: Victim, connection: string) {
  return add('call.dial_request', {
    requested_by: victim.owner,
    idempotency_key: 'sweep',
    connection_id: connection,
    extension: '101',
    number: '09120000000',
    due_at: new Date(Date.now() + 86_400_000),
  });
}

export async function seedCalls(add: Add, victim: Victim): Promise<Ids> {
  const ctiConnection = await add('call.pbx_connection', {
    name: 'مرکز',
    host: 'pbx.example',
    port: 5038,
  });
  const call = await add('call.call', {
    connection_id: ctiConnection,
    linkedid: 'sweep.1',
    direction: 'inbound',
    started_at: new Date(),
  });
  const recording = await add('call.recording', {
    call_id: call,
    storage: 'pbx',
    locator: 'sweep.wav',
    retain_until: new Date(Date.now() + 86_400_000),
  });
  const callTranscript = await add('call.transcript', {
    recording_id: recording,
    call_id: call,
    status: 'review',
    current_version: 1,
  });
  const segments = JSON.stringify([{ start: 0, end: 1, text: 'سلام' }]);
  const version = { transcript_id: callTranscript, number: 1, segments, origin: 'stt' };
  await add('call.transcript_version', version, 'transcript_id');
  const callAnalysis = await add('call.analysis', {
    transcript_id: callTranscript,
    call_id: call,
    status: 'done',
    transcript_version: 1,
    summary: 'احوال‌پرسی',
    sentiment: 'neutral',
    complaint: true,
  });
  const scheduledCall = await seedScheduledCall(add, victim, ctiConnection);
  return { ctiConnection, call, recording, callTranscript, callAnalysis, scheduledCall };
}
