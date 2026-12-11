// Quote and contract pages (T-542): the API's document shapes, the states the approval worker
// moves on by itself, what each grant allows now, and the readers of the document form. The API
// decides every step again; nothing here changes a state.
import type { MessageKey } from '@lavin/i18n';

export const TEMPLATES = ['quote', 'proposal', 'contract'] as const;
export type Template = (typeof TEMPLATES)[number];
export type DocumentKind = 'quote' | 'contract';

export interface SalesDocument {
  id: string;
  version: number;
  kind: DocumentKind;
  template_key: Template;
  title: string;
  paragraphs: string[];
  discount_percent: number;
  state: string;
  created_at: string;
}

export interface DocumentVersion extends SalesDocument {
  pdf_ready: boolean;
  link_expires_at: string | null;
  accepted_at: string | null;
}

const STATES = [
  'draft',
  'unconfigured',
  'review',
  'approving',
  'rejecting',
  'rejected',
  'ready',
  'sent',
  'viewed',
  'accepted',
  'superseded',
] as const;

export const isTemplate = (value: unknown): value is Template =>
  TEMPLATES.includes(value as Template);
export const kindOf = (template: Template): DocumentKind =>
  template === 'contract' ? 'contract' : 'quote';

/** The label of a state, or `null` for one this web version does not know. */
export function stateKey(state: string): MessageKey | null {
  return (STATES as readonly string[]).includes(state)
    ? (`crm.document.state.${state as (typeof STATES)[number]}` as const)
    : null;
}

/** States the approval worker moves on within seconds; the page reads again meanwhile. */
export const settling = (state: string) => ['draft', 'approving', 'rejecting'].includes(state);

/** What the caller may do with the latest version now. */
export function documentActions(document: SalesDocument, can: (permission: string) => boolean) {
  const grant = (action: string) => can(`crm.${document.kind}.${action}`);
  return {
    decide: grant('approve') && document.state === 'review',
    send: grant('send') && ['ready', 'sent', 'viewed'].includes(document.state),
    revise: grant('edit') && !settling(document.state) && document.state !== 'accepted',
  };
}

/** Paragraphs are separated by an empty line: 1–40 of them, each at most 2500 characters. */
export function readParagraphs(text: string) {
  const items = text
    .split(/\n\s*\n/u)
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0 || items.length > 40 || items.some((item) => item.length > 2500))
    return null;
  return items;
}

/** A discount percent with Latin or Persian digits: empty is 0; 0–100 with ≤ 2 decimals. */
export function readDiscount(text: string, toLatin: (value: string) => string) {
  const value = toLatin(text).trim().replace('٫', '.');
  if (value === '') return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/u.test(value)) return null;
  const percent = Number(value);
  return percent <= 100 ? percent : null;
}

const LINK_TOKEN = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/iu;
export const isLinkToken = (token: string) => LINK_TOKEN.test(token);

/** The token of the API's signed link (`/api/v1/public/sales/documents/{token}`). */
export function tokenOf(apiUrl: string) {
  const token = apiUrl.split('/').at(-1) ?? '';
  return isLinkToken(token) ? token : null;
}
