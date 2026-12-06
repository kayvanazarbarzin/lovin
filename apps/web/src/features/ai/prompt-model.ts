// Prompt registry as the admin page uses it (T-303 API): versions grouped per key and which steps
// a version offers. The API still decides every step (second approver, state, permission).

export type PromptStatus = 'draft' | 'candidate' | 'active' | 'retired' | 'rolled_back';
export type ModelRef = 'chat' | 'fast';
export const MODEL_REFS: readonly ModelRef[] = ['chat', 'fast'];
export const PROMPT_KEY = /^[a-z][a-z0-9_.-]{1,79}$/u;

export interface PromptVersion {
  id: string;
  key: string;
  version: number;
  status: PromptStatus;
  model_ref: ModelRef;
  params: { temperature?: number; max_tokens?: number };
  eval_run_id: string | null;
  created_by: string;
  approved_by: string | null;
  created_at: string;
}

export interface PromptDetail extends PromptVersion {
  body: string;
}

export type PromptStep = 'save' | 'submit' | 'delete' | 'activate' | 'rollback';

/** Keys in alphabetical order, each with its versions newest first. */
export function groupByKey(versions: PromptVersion[]): [string, PromptVersion[]][] {
  const byKey = new Map<string, PromptVersion[]>();
  for (const version of versions)
    byKey.set(version.key, [...(byKey.get(version.key) ?? []), version]);
  return [...byKey]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list]) => [key, list.sort((a, b) => b.version - a.version)]);
}

export function stepsFor(
  version: PromptVersion,
  grants: { canEdit: boolean; canPublish: boolean },
): PromptStep[] {
  if (version.status === 'draft') return grants.canEdit ? ['save', 'submit', 'delete'] : [];
  if (version.status === 'candidate') return grants.canPublish ? ['activate'] : [];
  const wasActive = version.status === 'retired' || version.status === 'rolled_back';
  return wasActive && version.approved_by && grants.canPublish ? ['rollback'] : [];
}
