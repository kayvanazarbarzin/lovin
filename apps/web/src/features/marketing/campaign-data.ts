// Server-side reads of one campaign's page (T-326). Parts the caller may not see are left empty
// rather than asked for: a denied call would write an audit row on every page view.
import type { Session } from '../../lib/auth/store.ts';
import { apiFetch } from '../../lib/session.ts';
import {
  decisionCards,
  type Campaign,
  type CampaignStep,
  type DecisionCard,
  type LeadForm,
  type Segment,
  type ShortLink,
  type Touchpoint,
} from './campaign-model.ts';

type Permissions = Record<string, unknown>;

async function items<T>(session: Session, path: string): Promise<T[]> {
  const response = await apiFetch(session, path);
  return response.ok ? ((await response.json()) as { items: T[] }).items : [];
}

/** The campaign's cards awaiting a decision on the `marketing` board. */
async function loadDecisions(session: Session, campaign: Campaign): Promise<DecisionCard[]> {
  const boards = await apiFetch(session, '/tasks/boards');
  if (!boards.ok) return [];
  const list = (await boards.json()) as { id: string; key: string }[];
  const board = list.find((item) => item.key === 'marketing');
  if (!board) return [];
  const response = await apiFetch(session, `/tasks/boards/${board.id}`);
  if (!response.ok) return [];
  const { columns } = (await response.json()) as { columns: Parameters<typeof decisionCards>[0] };
  return decisionCards(columns, campaign);
}

export interface CampaignPageData {
  touchpoints: Touchpoint[];
  links: ShortLink[];
  forms: LeadForm[];
  steps: CampaignStep[];
  segments: Segment[];
  accounts: { id: string; display_name: string; provider: string }[];
  drafts: { id: string; title: string }[];
  decisions: DecisionCard[];
}

export async function loadCampaignPage(
  session: Session,
  campaign: Campaign,
  permissions: Permissions,
): Promise<CampaignPageData> {
  const base = `/campaigns/${campaign.id}`;
  const [touchpoints, forms, steps, segments, accounts, drafts, decisions] = await Promise.all([
    items<Touchpoint>(session, `${base}/touchpoints`),
    items<LeadForm>(session, `${base}/lead-forms`),
    items<CampaignStep>(session, `${base}/steps`),
    items<Segment>(session, '/marketing/segments'),
    permissions['channels.account.view']
      ? apiFetch(session, '/channels/accounts').then((r) => (r.ok ? r.json() : []))
      : [],
    permissions['content.draft.view']
      ? items<{ id: string; title: string }>(session, '/drafts')
      : [],
    permissions['tasks.board.view'] ? loadDecisions(session, campaign) : [],
  ]);
  const links = await Promise.all(
    touchpoints.map((touchpoint) =>
      items<ShortLink>(session, `${base}/touchpoints/${touchpoint.id}/short-links`),
    ),
  );
  return {
    touchpoints,
    links: links.flat(),
    forms,
    steps,
    segments,
    accounts: Array.isArray(accounts) ? accounts : [],
    drafts,
    decisions,
  };
}
