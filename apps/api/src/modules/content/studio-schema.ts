// Zod shapes of the brief and idea API (T-313). Text is Persian-normalized at the edge.
import { normalizePersian } from '@lavin/i18n';
import { z } from 'zod';
import type { BriefRow } from './briefs.ts';
import type { Candidate } from './idea-checks.ts';
import type { IdeaRow } from './ideas.ts';

const text = (max: number) => z.string().trim().max(max).transform(normalizePersian);
const required = (max: number) => z.string().trim().min(1).max(max).transform(normalizePersian);
const link = z.url({ protocol: /^https?$/u }).max(2000);
const source = z.strictObject({ title: required(200), url: link.optional() });

const briefFields = {
  title: required(200),
  goal: text(2000),
  audience: text(2000),
  channel: text(100),
  format: text(100),
  time_budget_hours: z.int().min(1).max(10_000).nullable(),
  constraints: text(4000),
  sources: z.array(source).max(30),
};
export const briefCreate = z.strictObject({
  brand_id: z.guid(),
  title: briefFields.title,
  goal: briefFields.goal.default(''),
  audience: briefFields.audience.default(''),
  channel: briefFields.channel.default(''),
  format: briefFields.format.default(''),
  time_budget_hours: briefFields.time_budget_hours.default(null),
  constraints: briefFields.constraints.default(''),
  sources: briefFields.sources.default([]),
});
export const briefPatch = z
  .strictObject(briefFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'empty patch');

const tags = z.array(required(50)).max(30);
const ideaFields = {
  body: required(5000),
  link: link.nullable(),
  asset_id: z.guid().nullable(),
  voice_asset_id: z.guid().nullable(),
  brief_id: z.guid().nullable(),
  category: text(100),
  tags,
  priority: z.int().min(1).max(5),
  source: text(200),
};
export const ideaCreate = z.strictObject({
  brand_id: z.guid(),
  body: ideaFields.body,
  link: ideaFields.link.default(null),
  asset_id: ideaFields.asset_id.default(null),
  voice_asset_id: ideaFields.voice_asset_id.default(null),
  brief_id: ideaFields.brief_id.default(null),
  category: ideaFields.category.default(''),
  tags: tags.default([]),
  priority: ideaFields.priority.default(3),
  source: ideaFields.source.default(''),
});
export const ideaPatch = z
  .strictObject({ ...ideaFields, status: z.enum(['new', 'archived']) })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'empty patch');
export const ideaQuery = z.object({
  brand_id: z.guid().optional(),
  status: z.enum(['new', 'converted', 'archived']).optional(),
  tag: required(50).optional(),
});
export const briefQuery = z.object({ brand_id: z.guid().optional() });

const iso = z.iso.datetime();
const stamps = { version: z.number().int(), created_at: iso, updated_at: iso };
export const briefView = z.object({
  id: z.guid(),
  brand_id: z.guid(),
  business_unit_id: z.guid(),
  owner_id: z.guid(),
  title: z.string(),
  goal: z.string(),
  audience: z.string(),
  channel: z.string(),
  format: z.string(),
  time_budget_hours: z.number().int().nullable(),
  constraints: z.string(),
  sources: z.array(z.object({ title: z.string(), url: z.string().optional() })),
  ...stamps,
});
const candidate = z.object({ id: z.guid(), body: z.string(), score: z.number() });
export const ideaView = z.object({
  id: z.guid(),
  brand_id: z.guid(),
  business_unit_id: z.guid(),
  owner_id: z.guid(),
  body: z.string(),
  link: z.string().nullable(),
  asset_id: z.guid().nullable(),
  voice_asset_id: z.guid().nullable(),
  brief_id: z.guid().nullable(),
  category: z.string(),
  tags: z.array(z.string()),
  priority: z.number().int(),
  source: z.string(),
  status: z.enum(['new', 'converted', 'archived']),
  duplicate_of_id: z.guid().nullable(),
  duplicate_score: z.number().nullable(),
  task_id: z.guid().nullable(),
  duplicates: z.array(candidate).optional(),
  ...stamps,
});

const stampsOf = (row: { version: string; created_at: Date; updated_at: Date }) => ({
  version: Number(row.version),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});
export const toBriefView = (row: BriefRow) => ({ ...row, ...stampsOf(row) });
export const toIdeaView = (row: IdeaRow, duplicates?: Candidate[]) => ({
  ...row,
  ...stampsOf(row),
  ...(duplicates ? { duplicates } : {}),
});
