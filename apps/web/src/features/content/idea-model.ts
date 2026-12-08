// Briefs and the idea inbox as the /content/ideas and /content/briefs pages use them (T-313 API):
// form text → API body (tags split on commas, sources one per line as "title | url"), and the
// duplicate score as a percent. The API still validates, normalizes and decides every step.

export type IdeaStatus = 'new' | 'converted' | 'archived';
export const IDEA_STATUSES: readonly IdeaStatus[] = ['new', 'converted', 'archived'];
export const PRIORITIES = [1, 2, 3, 4, 5] as const;

export interface IdeaDuplicate {
  id: string;
  body: string;
  score: number;
}

export interface Idea {
  id: string;
  brand_id: string;
  owner_id: string;
  body: string;
  link: string | null;
  asset_id: string | null;
  voice_asset_id: string | null;
  brief_id: string | null;
  category: string;
  tags: string[];
  priority: number;
  source: string;
  status: IdeaStatus;
  duplicate_of_id: string | null;
  duplicate_score: number | null;
  task_id: string | null;
  duplicates?: IdeaDuplicate[];
  version: number;
  created_at: string;
}

export interface Brief {
  id: string;
  brand_id: string;
  title: string;
  goal: string;
  audience: string;
  channel: string;
  format: string;
  time_budget_hours: number | null;
  constraints: string;
  sources: { title: string; url?: string }[];
  version: number;
  created_at: string;
}

export type IdeaForm = Record<(typeof IDEA_FIELDS)[number], string>;
export const IDEA_FIELDS = [
  'brand_id',
  'body',
  'link',
  'brief_id',
  'asset_id',
  'voice_asset_id',
  'category',
  'tags',
  'priority',
  'source',
] as const;

export type BriefForm = Record<(typeof BRIEF_FIELDS)[number], string>;
export const BRIEF_FIELDS = [
  'brand_id',
  'title',
  'goal',
  'audience',
  'channel',
  'format',
  'time_budget_hours',
  'constraints',
  'sources',
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const WEB = /^https?:\/\/\S+$/iu;
type Parsed<T> = { ok: true; value: T } | { ok: false };

/** Comma (Latin or Persian) or line separated, trimmed, without blanks or repeats. */
export function splitTags(text: string): string[] {
  const tags = text.split(/[,،\n]/u).map((tag) => tag.trim());
  return [...new Set(tags.filter(Boolean))];
}

const optionalId = (text: string) => (text ? (UUID.test(text) ? text : undefined) : null);

export function ideaInput(form: IdeaForm): Parsed<Record<string, unknown>> {
  const body = form.body.trim();
  const link = form.link.trim();
  const priority = Number(form.priority || '3');
  const ids = {
    brief_id: optionalId(form.brief_id),
    asset_id: optionalId(form.asset_id),
    voice_asset_id: optionalId(form.voice_asset_id),
  };
  const tags = splitTags(form.tags);
  const valid =
    UUID.test(form.brand_id) &&
    body.length > 0 &&
    body.length <= 5000 &&
    (link === '' || WEB.test(link)) &&
    Object.values(ids).every((id) => id !== undefined) &&
    PRIORITIES.includes(priority as 1) &&
    tags.length <= 30 &&
    tags.every((tag) => tag.length <= 50);
  if (!valid) return { ok: false };
  return {
    ok: true,
    value: {
      brand_id: form.brand_id,
      body,
      link: link || null,
      ...ids,
      category: form.category.trim(),
      tags,
      priority,
      source: form.source.trim(),
    },
  };
}

/** One source per line: "title | https://…" or just a title. */
export function parseSources(text: string): Parsed<{ title: string; url?: string }[]> {
  const sources = [];
  for (const line of text
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)) {
    const [title = '', url = ''] = line.split('|').map((part) => part.trim());
    if (!title || title.length > 200 || (url && !WEB.test(url))) return { ok: false };
    sources.push(url ? { title, url } : { title });
  }
  return sources.length <= 30 ? { ok: true, value: sources } : { ok: false };
}

export function briefInput(form: BriefForm): Parsed<Record<string, unknown>> {
  const title = form.title.trim();
  const hours = form.time_budget_hours.trim();
  const budget = hours ? Number(hours) : null;
  const sources = parseSources(form.sources);
  const validBudget =
    budget === null || (Number.isInteger(budget) && budget >= 1 && budget <= 10_000);
  if (!UUID.test(form.brand_id) || !title || title.length > 200 || !validBudget || !sources.ok)
    return { ok: false };
  return {
    ok: true,
    value: {
      brand_id: form.brand_id,
      title,
      goal: form.goal.trim(),
      audience: form.audience.trim(),
      channel: form.channel.trim(),
      format: form.format.trim(),
      time_budget_hours: budget,
      constraints: form.constraints.trim(),
      sources: sources.value,
    },
  };
}

export const scorePercent = (score: number) => Math.round(score * 100);
