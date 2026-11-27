// Service-task handlers by external-worker topic (P0 processes, T-118). A handler returns the
// variables to set on the process; throwing makes the job fail and retry, then a dead letter.
import type { ExternalJob } from '@lavin/workflow-facade';
import type { CoreApi } from './core-api.ts';

export type JobHandler = (job: ExternalJob) => Promise<Record<string, unknown>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidVariable(job: ExternalJob, name: string): string {
  const value = job.variables[name];
  if (typeof value !== 'string' || !UUID.test(value))
    throw new Error(`process variable ${name} must be a UUID`);
  return value;
}

/** BPM-LEAD-01: assign the lead and record the follow-up result on it (Corteza via the Core API). */
export function leadHandlers(api: CoreApi): Record<string, JobHandler> {
  const patchLead = async (leadId: string, change: Record<string, unknown>) => {
    const lead = await api<{ version: number }>({ method: 'GET', path: `/leads/${leadId}` });
    await api({
      method: 'PATCH',
      path: `/leads/${leadId}`,
      body: change,
      headers: { 'if-match': `"${lead.version}"`, 'content-type': 'application/merge-patch+json' },
    });
  };
  return {
    'lead.assign': async (job) => {
      const ownerId = uuidVariable(job, 'ownerId');
      await patchLead(uuidVariable(job, 'leadId'), { owner_id: ownerId });
      return { assignedTo: ownerId };
    },
    'lead.status': async (job) => {
      const status = job.variables['qualified'] === true ? 'qualified' : 'disqualified';
      await patchLead(uuidVariable(job, 'leadId'), { status });
      return { leadStatus: status };
    },
  };
}
