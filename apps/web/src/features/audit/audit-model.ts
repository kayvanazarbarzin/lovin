// The audit log page (T-612): the filters its URL holds, the query of `GET /audit/events`, and the
// words for what the API records as codes. An action code is `<object>.<verb>`; a code without
// words is shown as it is.
import { isMessageKey, type Translate } from '@lavin/i18n';
import { UUID } from '../../lib/uuid.ts';
import { nextDayStart } from '../analytics/dashboard-model.ts';

export interface AuditEvent {
  id: string;
  occurred_at: string;
  actor_type: 'user' | 'service' | 'system';
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  outcome: 'success' | 'denied' | 'error';
  changes: Record<string, unknown> | null;
  correlation_id: string;
}
export interface AuditPage {
  items: AuditEvent[];
  next_cursor: string | null;
}

export interface AuditFilters {
  /** The UTC start of the first and of the last chosen day. */
  from?: string;
  to?: string;
  type?: string;
  actor?: string;
  record?: string;
  request?: string;
}
type SearchParams = Record<string, string | string[] | undefined>;

/** Records people look for first; any other type can still come in through the address. */
export const RECORD_TYPES = [
  'lead',
  'deal',
  'contact',
  'account',
  'customer_group',
  'case',
  'task',
  'conversation',
  'content.draft',
  'content.publication',
  'channels.broadcast',
  'marketing.campaign',
  'meeting',
  'cti.recording',
  'analytics.export',
  'user_profile',
  'iam.role',
  'setting',
  'secret',
  'plugin',
  'workflow_definition',
  'prompt_version',
] as const;
/** A refused request is recorded under its permission's object, not under the record's type. */
export const REFUSED_TYPES = [
  'crm.lead',
  'crm.deal',
  'crm.contact',
  'crm.account',
  'support.case',
  'admin.settings',
  'iam.user',
] as const;

const TYPE_OBJECT: Record<string, string> = {
  lead: 'crm.lead',
  deal: 'crm.deal',
  contact: 'crm.contact',
  account: 'crm.account',
  customer_group: 'crm.group',
  quote: 'crm.quote',
  contract: 'crm.contract',
  case: 'support.case',
  task: 'tasks.task',
  conversation: 'inbox.conversation',
  meeting: 'meeting.room',
  setting: 'admin.settings',
  secret: 'admin.secrets',
  kek: 'admin.kek',
  user_profile: 'iam.user',
  'orgs.user_profile': 'org.profile',
  group_role_mapping: 'iam.group',
  team: 'org.team',
  business_unit: 'org.unit',
  work_calendar: 'org.calendar',
  prompt_version: 'ai.prompt',
  ai_tool_action: 'ai.tool',
  knowledge_document: 'ai.knowledge',
  workflow_definition: 'bpm.definition',
  'analytics.export': 'analytics.data',
  'content.brand_core_version': 'content.brand.core',
  sale_quota: 'sales.quota',
  sale_territory: 'sales.territory',
};
const IDENTIFIER = /^[\w.@-]{1,255}$/u;
const CURSOR = /^[1-9]\d{0,18}$/u;

const matching = (value: string | string[] | undefined, pattern: RegExp) =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;
const instant = (value: string | string[] | undefined) =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? new Date(value).toISOString()
    : undefined;
const present = <Values extends object>(values: Values) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

/** The valid filters of the page URL; anything else is ignored. */
export const readFilters = (params: SearchParams): AuditFilters =>
  present({
    from: instant(params['from']),
    to: instant(params['to']),
    type: matching(params['type'], IDENTIFIER),
    actor: matching(params['actor'], IDENTIFIER),
    record: matching(params['record'], IDENTIFIER),
    request: matching(params['request'], UUID),
  });

export const readCursor = (params: SearchParams) => matching(params['cursor'], CURSOR);

/** The API query: the API's `to` is inclusive, so the last day ends a millisecond before the next. */
export function apiQuery(filters: AuditFilters, cursor?: string): string {
  const to = filters.to ? new Date(Date.parse(nextDayStart(filters.to)) - 1).toISOString() : null;
  const query = present({
    limit: '50',
    from: filters.from,
    to: to ?? undefined,
    entity_type: filters.type,
    actor_id: filters.actor,
    entity_id: filters.record,
    correlation_id: filters.request,
    cursor,
  });
  return new URLSearchParams(query as Record<string, string>).toString();
}

export function pageHref(filters: AuditFilters, cursor?: string): string {
  const query = new URLSearchParams(present({ ...filters, cursor }) as Record<string, string>);
  return query.size ? `/admin/audit?${query.toString()}` : '/admin/audit';
}

/** The words for a permission object such as `crm.lead`, or null. */
function objectWords(object: string, t: Translate): string | null {
  const key = `audit.object.${object}`;
  return isMessageKey(key) ? t(key) : null;
}

/** «سرنخ: ویرایش» for `crm.lead.edit`; the code itself when a part has no words. */
export function actionWords(action: string, t: Translate): string {
  const dot = action.lastIndexOf('.');
  const object = objectWords(action.slice(0, dot), t);
  const verb = `audit.verb.${action.slice(dot + 1)}`;
  return object && isMessageKey(verb) ? t('audit.words', { object, verb: t(verb) }) : action;
}

export const typeWords = (type: string, t: Translate): string =>
  objectWords(TYPE_OBJECT[type] ?? type, t) ?? type;

/** The choices of the record type filter; a type that only the address names is added. */
export function typeOptions(t: Translate, chosen?: string) {
  const options: { value: string; label: string }[] = [
    { value: '', label: t('audit.type.all') },
    ...RECORD_TYPES.map((value) => ({ value, label: typeWords(value, t) })),
    ...REFUSED_TYPES.map((value) => ({
      value,
      label: t('audit.type.denied', { name: typeWords(value, t) }),
    })),
  ];
  if (chosen && !options.some((option) => option.value === chosen))
    options.push({ value: chosen, label: typeWords(chosen, t) });
  return options;
}

/** The recorded details as lines of name and value; what the API hid on writing is named so. */
export function detailLines(changes: AuditEvent['changes'], t: Translate) {
  return Object.entries(changes ?? {}).map(([name, value]) => ({
    name,
    value:
      value === '[REDACTED]'
        ? t('audit.hidden')
        : typeof value === 'string'
          ? value
          : JSON.stringify(value),
  }));
}
