// Security sweep (T-417): which seeded row each path parameter names. Paths whose parameters are
// names inside the caller's own tenant (setting keys, locales, pipeline keys) or public tokens
// have no foreign id to try; `fill` returns null for them.
import { randomUUID } from 'node:crypto';
import type { Ids } from './sweep-insert.ts';

/** Longest prefix first: `/leads/merges/{id}` before `/leads/{id}`. */
const RESOURCES: [prefix: string, params: Record<string, string>][] = [
  ['/sales/documents/{id}', { id: 'salesDocument', version: 'one' }],
  ['/sales/erp-writes/{id}', { id: 'erpWrite' }],
  ['/sales/territories/{id}', { id: 'territory' }],
  ['/sales/quotas/{id}', { id: 'quota' }],
  ['/customer-groups/{id}', { id: 'customerGroup', accountId: 'account' }],
  ['/notifications/{id}', { id: 'notification' }],
  ['/leads/merges/{id}', { id: 'leadMerge' }],
  ['/leads/{id}', { id: 'lead' }],
  ['/contacts/{id}', { id: 'contact' }],
  ['/accounts/{id}', { id: 'account' }],
  ['/deals/{id}', { id: 'deal' }],
  ['/tasks/boards/{boardId}', { boardId: 'board' }],
  ['/tasks/views/{id}', { id: 'view' }],
  [
    '/tasks/{id}',
    { id: 'task', itemId: 'checklistItem', dependsOnId: 'otherTask', attachmentId: 'attachment' },
  ],
  ['/workflows/definitions/{id}', { id: 'workflowDefinition' }],
  ['/workflows/tasks/{id}', { id: 'task' }],
  ['/cases/{id}', { id: 'case' }],
  ['/meetings/recordings/{id}', { id: 'meetingRecording' }],
  ['/meetings/{id}', { id: 'meeting', inviteeId: 'invitee' }],
  ['/channels/accounts/{id}', { id: 'channelAccount' }],
  ['/channels/broadcasts/{id}', { id: 'broadcast' }],
  ['/inbox/conversations/{id}', { id: 'conversation' }],
  ['/cti/connections/{id}', { id: 'ctiConnection' }],
  ['/cti/agents/{id}', { id: 'member' }],
  ['/cti/calls/scheduled/{id}', { id: 'scheduledCall' }],
  ['/cti/calls/{id}', { id: 'call' }],
  ['/cti/recordings/{id}', { id: 'recording' }],
  ['/cti/transcripts/{id}', { id: 'callTranscript' }],
  ['/cti/call-analyses/{id}', { id: 'callAnalysis' }],
  ['/brands/{id}', { id: 'brand', versionId: 'brandCoreVersion' }],
  ['/assets/{id}', { id: 'asset' }],
  ['/transcripts/{id}', { id: 'transcript' }],
  ['/video-projects/{id}', { id: 'videoProject' }],
  ['/briefs/{id}', { id: 'brief' }],
  ['/ideas/{id}', { id: 'idea' }],
  ['/drafts/{id}', { id: 'draft', number: 'one' }],
  ['/renders/{id}', { id: 'render', number: 'one' }],
  ['/publications/{id}', { id: 'publication' }],
  ['/templates/{id}', { id: 'template' }],
  ['/marketing/workspaces/{id}', { id: 'workspace' }],
  [
    '/campaigns/{id}',
    {
      id: 'campaign',
      touchpointId: 'touchpoint',
      formId: 'leadForm',
      suggestionId: 'campaignSuggestion',
    },
  ],
  ['/marketing/segments/{id}', { id: 'segment' }],
  ['/marketing/seo/pages/{id}', { id: 'leadForm' }],
  ['/marketing/nurture-programs/{id}', { id: 'nurtureProgram' }],
  ['/marketing/ad-accounts/{id}', { id: 'adAccount' }],
  ['/marketing/ad-connectors/{id}', { id: 'adAccount' }],
  ['/marketing/ad-sets/{id}', { id: 'adSet', day: 'day' }],
  ['/experiments/{id}', { id: 'experiment' }],
  ['/reports/dashboard/exports/{id}', { id: 'dashboardExport' }],
  ['/ai/actions/{id}', { id: 'aiAction' }],
  ['/ai/prompts/{id}', { id: 'prompt' }],
  ['/ai/releases/{id}', { id: 'release' }],
  ['/knowledge/documents/{id}', { id: 'knowledgeDocument' }],
  ['/eval/suites/{id}', { id: 'evalSuite', number: 'one' }],
  ['/eval/runs/{id}', { id: 'evalRun', itemId: 'runItem' }],
  ['/admin/users/{id}', { id: 'member' }],
  ['/admin/group-mappings/requests/{id}', { id: 'mappingRequest' }],
  ['/admin/group-mappings/{id}', { id: 'groupMapping' }],
  ['/admin/plugins/requests/{id}', { id: 'pluginRequest' }],
  ['/admin/organization/business-units/{id}', { id: 'unit', userId: 'member' }],
  ['/admin/organization/teams/{id}', { id: 'team', userId: 'member' }],
  ['/admin/organization/calendars/{id}', { id: 'calendar' }],
];

/** Paths with these parameters are never tried with foreign ids (see the file comment). */
// `pluginId`: plugins are installed for the whole deployment; a tenant only switches its own use.
export const NAMED = /\{(key|name|locale|token|code|provider|accountAlias|pipelineKey|pluginId)\}/;

/** The path with the victim's ids (`random` = fresh ids nobody owns), or null when not by id. */
export function fill(path: string, ids: Ids, random = false): string | null {
  if (!path.includes('{') || NAMED.test(path)) return null;
  const entry = RESOURCES.find(([prefix]) => path.startsWith(prefix));
  if (!entry) throw new Error(`sweep: no seeded resource for ${path}`);
  return path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const resource = entry[1][name];
    if (!resource) throw new Error(`sweep: ${path} parameter ${name} has no resource`);
    if (resource === 'one') return '1';
    if (resource === 'day') return '2031-03-21';
    if (random) return randomUUID();
    const id = ids[resource];
    if (!id) throw new Error(`sweep: resource ${resource} was not seeded`);
    return id;
  });
}
