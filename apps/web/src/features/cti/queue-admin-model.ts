// Call-center admin page (T-582): the queue form and an agent's skill rows become API bodies,
// checked the way the API checks them so the page names the fault before anything is sent.
import type { MessageKey } from '@lavin/i18n';
import { UUID } from '../../lib/uuid.ts';
import type { CallQueue } from './supervisor-model.ts';

const SKILL = /^[a-z0-9_.-]{1,64}$/u;
const QUEUE_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
export const MAX_SKILLS = 20;
export const LEVELS = [1, 2, 3, 4, 5] as const;

export interface SkillRow {
  skill: string;
  level: number;
}

/** A queue as the admin page lists it: the supervisor shape plus what the gateway applied. */
export interface AdminQueue extends CallQueue {
  connection_id: string;
  members: { extension: string; penalty: number }[];
  synced_at: string | null;
}

export interface Agent {
  userId: string;
  extensions: string[];
}

type Checked<T> = { ok: true; value: T } | { ok: false; problem: MessageKey };

/** Skill names are lower-case Latin; a typed upper-case letter or outer space is not a fault. */
const skillName = (value: string) => value.trim().toLowerCase();

/** Rows with a skill → the `PUT /cti/agents/{id}/skills` body; blank rows are dropped. */
export function checkSkills(rows: SkillRow[]): Checked<{ skills: SkillRow[] }> {
  const skills = rows
    .map((row) => ({ skill: skillName(row.skill), level: row.level }))
    .filter((row) => row.skill !== '');
  if (skills.length > MAX_SKILLS) return { ok: false, problem: 'cti.queues.problem.tooMany' };
  if (skills.some((row) => !SKILL.test(row.skill)))
    return { ok: false, problem: 'cti.queues.problem.skill' };
  if (skills.some((row) => !(LEVELS as readonly number[]).includes(row.level)))
    return { ok: false, problem: 'cti.queues.problem.level' };
  if (new Set(skills.map((row) => row.skill)).size !== skills.length)
    return { ok: false, problem: 'cti.queues.problem.duplicate' };
  return { ok: true, value: { skills } };
}

/** The queue form → the `PUT /cti/queues` body. */
export function queueBody(
  form: FormData,
): Checked<{ connection_id: string; name: string; skill: string }> {
  const text = (key: string) => String(form.get(key) ?? '').trim();
  const body = {
    connection_id: text('connection'),
    name: text('name'),
    skill: skillName(text('skill')),
  };
  if (!UUID.test(body.connection_id))
    return { ok: false, problem: 'cti.queues.problem.connection' };
  if (!QUEUE_NAME.test(body.name)) return { ok: false, problem: 'cti.queues.problem.name' };
  if (!SKILL.test(body.skill)) return { ok: false, problem: 'cti.queues.problem.skill' };
  return { ok: true, value: body };
}

/** People mapped to an extension on any connection, each once, in extension order. */
export function agentsOf(mappings: { extension: string; user_id: string }[]): Agent[] {
  const byUser = new Map<string, string[]>();
  for (const { extension, user_id: userId } of mappings) {
    byUser.set(userId, [...(byUser.get(userId) ?? []), extension]);
  }
  const agents = [...byUser].map(([userId, extensions]) => ({
    userId,
    extensions: [...new Set(extensions)].sort(),
  }));
  return agents.sort((a, b) => (a.extensions[0] ?? '').localeCompare(b.extensions[0] ?? ''));
}
