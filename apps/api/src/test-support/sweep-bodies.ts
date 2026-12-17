// Security sweep (T-417): request bodies the schema alone cannot describe — either-or rules,
// cross-field rules and checks that run in the handler before the lookup. Merged over the body
// built from the route's schema, so the write reaches the handler's tenant check.
const ID = '00000000-0000-4000-8000-00000000abcd';

export const BODY_OVERRIDES: Record<string, Record<string, unknown>> = {
  'POST /inbox/conversations/{id}/assign': { team_id: ID },
  'POST /publications/{id}/evidence': { url: 'https://example.com/post' },
  'POST /drafts/{id}/publications': { chat_id: '@sweep_channel' },
  'PUT /admin/users/{id}/roles': {
    bindings: [{ role_id: ID, scope_type: 'tenant', scope_id: null }],
  },
  'PUT /admin/organization/calendars/{id}': {
    time_zone: 'Asia/Tehran',
    work_week: [6, 0, 1, 2, 3],
    day_start: '08:00',
    day_end: '16:00',
    holidays: [],
  },
  'PATCH /ai/prompts/{id}': { body: 'متن آزمایشی' },
  'PUT /video-projects/{id}': { timeline: { tracks: [] } },
  'POST /eval/suites/{id}/rubrics': { rubric: { judges: {}, checks: {} } },
  'POST /campaigns/{id}/costs': {
    period_starts_at: '2031-03-20T20:30:00.000Z',
    period_ends_at: '2031-03-21T20:30:00.000Z',
  },
  'POST /marketing/nurture-programs/{id}/enrollments': {
    contact_ids: ['1'],
    segment_version_id: undefined,
  },
  'PUT /sales/erp-connector': {
    enabled: false,
    definition: {
      auth: { mode: 'none' },
      customer: {
        request: { method: 'GET', url: 'https://erp.example.com/customers' },
        items: 'items',
        fields: { id: 'Id', name: 'Name' },
      },
    },
    secrets: {},
  },
  'PUT /marketing/ad-connectors/{id}': {
    enabled: false,
    definition: {
      request: { method: 'GET', url: 'https://ads.example.com/report?from={from}&to={to}' },
      items: 'data',
      fields: {
        ad_set_id: 'id',
        day: 'day',
        spend: 'spend',
        impressions: 'views',
        clicks: 'clicks',
      },
    },
    secrets: {},
  },
  'POST /campaigns/{id}/experiments': {
    target: 'touchpoint_text',
    touchpoint_id: ID,
    lead_form_id: undefined,
    variants: [
      { key: 'a', text: 'الف', weight: 50, baseline: true },
      { key: 'b', text: 'ب', weight: 50, baseline: false },
    ],
  },
};

/** Bodies of routes that take text instead of JSON. */
export const TEXT_BODIES: Record<string, string> = {
  'POST /eval/suites/{id}/import': 'category,input,expected\ngeneral,سلام,پاسخ\n',
};

/** Headers whose format a route checks before the lookup. */
export const HEADER_OVERRIDES: Record<string, Record<string, string>> = {
  'PUT /admin/users/{id}/roles': { 'if-match': '"sweep-etag-1"' },
};
