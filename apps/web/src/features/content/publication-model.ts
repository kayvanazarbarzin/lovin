// Publications of a draft on its page (T-572, API from T-324/T-324c): record shapes, which accounts
// and renders a target may use, form text → API body (a Jalali day plus a clock time in Tehran),
// and which actions each state allows. The API decides scope, times and states; this only spares
// people requests that cannot succeed.
import type { MessageKey } from '@lavin/i18n';
import { atTime } from '../marketing/campaign-model.ts';
import type { Render } from './template-model.ts';

export const PUBLISH_PROVIDERS = ['bale', 'telegram', 'rubika'] as const;
export type PublishProvider = (typeof PUBLISH_PROVIDERS)[number];
export type PublicationStatus =
  'scheduled' | 'publishing' | 'published' | 'awaiting_manual' | 'failed' | 'cancelled';

export interface Publication {
  id: string;
  review_id: string;
  version_number: number;
  account_id: string;
  provider: string;
  chat_id: string;
  render_id: string | null;
  /** Own time; null = the review's. It goes out at the later of both. */
  publish_at: string | null;
  status: PublicationStatus;
  method: 'native' | 'manual' | null;
  provider_ref: string | null;
  bundle: {
    text: string;
    render_id: string | null;
    files: { number: number; media_type: string }[];
  } | null;
  task_id: string | null;
  evidence: { url: string | null; attachment_id: string | null; by: string; at: string } | null;
  error: string | null;
  version: number;
}

export interface Review {
  id: string;
  version_number: number;
  status: string;
  publish_at: string | null;
}

export interface PublishAccount {
  id: string;
  provider: string;
  display_name: string;
  status?: string;
}

/** A file a person attached to a manual publish card (evidence candidate). */
export interface CardFile {
  id: string;
  file_name: string;
  scan_status: string;
}

const CLOSED_REVIEWS = new Set(['published', 'exported', 'superseded', 'withdrawn']);
const IMAGE_KINDS = new Set(['post', 'story', 'carousel']);
const CHAT_ID_MAX = 64;
const HTTPS = /^https:\/\/\S+$/iu;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const isPublishProvider = (provider: string): provider is PublishProvider =>
  (PUBLISH_PROVIDERS as readonly string[]).includes(provider);

export const providerKey = (provider: string): MessageKey =>
  isPublishProvider(provider) ? `channels.provider.${provider}` : 'publication.provider.other';

export const openReview = (reviews: Review[]) =>
  reviews.find((review) => !CLOSED_REVIEWS.has(review.status));

export const publishAccounts = (accounts: PublishAccount[]) =>
  accounts.filter(
    (account) => isPublishProvider(account.provider) && account.status !== 'disabled',
  );

/** Finished image renders of the reviewed version: the only ones a native post may carry. */
export const imageRenders = (renders: Render[], versionNumber: number) =>
  renders.filter(
    (render) =>
      render.status === 'done' &&
      render.version_number === versionNumber &&
      IMAGE_KINDS.has(render.kind),
  );

/** The instant a target goes out: the later of its own time and its review's. */
export function effectiveTime(publication: Publication, review: Review | undefined) {
  const own = publication.publish_at;
  const reviewed = review?.publish_at ?? null;
  if (!own || !reviewed) return own ?? reviewed;
  return new Date(own) > new Date(reviewed) ? own : reviewed;
}

export const isInFlight = (publications: Publication[]) =>
  publications.some((publication) => publication.status === 'publishing');
export const needsEvidence = (publication: Publication) =>
  publication.status === 'awaiting_manual' || publication.status === 'failed';
export const canRetime = (publication: Publication) => publication.status === 'scheduled';

export type Result<T> = { ok: true; value: T } | { ok: false; code: string };
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;

/** No day means the review's time; a day without a clock time means its start. */
export function ownTime(day: string, time: string): Result<string | null> {
  if (!day) return { ok: true, value: null };
  const at = atTime(day, time.trim() || '00:00');
  return at ? { ok: true, value: at } : invalid;
}

export interface TargetForm {
  account_id: string;
  chat_id: string;
  render_id: string;
  day: string;
  time: string;
}

export interface TargetBody {
  account_id: string;
  chat_id: string;
  render_id?: string;
  publish_at?: string;
}

export function targetBody(form: TargetForm): Result<TargetBody> {
  const chatId = form.chat_id.trim();
  if (!UUID.test(form.account_id) || !chatId || chatId.length > CHAT_ID_MAX) return invalid;
  if (form.render_id && !UUID.test(form.render_id)) return invalid;
  const time = ownTime(form.day, form.time);
  if (!time.ok) return time;
  return {
    ok: true,
    value: {
      account_id: form.account_id,
      chat_id: chatId,
      ...(form.render_id ? { render_id: form.render_id } : {}),
      ...(time.value ? { publish_at: time.value } : {}),
    },
  };
}

export interface EvidenceBody {
  url?: string;
  attachment_id?: string;
}

/** An https link and/or one of the manual card's files; at least one. */
export function evidenceBody(url: string, attachmentId: string): Result<EvidenceBody> {
  const link = url.trim();
  if (link && !HTTPS.test(link)) return { ok: false, code: 'EVIDENCE_LINK' };
  if (attachmentId && !UUID.test(attachmentId)) return invalid;
  if (!link && !attachmentId) return { ok: false, code: 'EVIDENCE_REQUIRED' };
  return {
    ok: true,
    value: {
      ...(link ? { url: link } : {}),
      ...(attachmentId ? { attachment_id: attachmentId } : {}),
    },
  };
}

/** Card files a person may offer as evidence: those the virus scan did not refuse. */
export const evidenceFiles = (files: CardFile[]) =>
  files.filter((file) => file.scan_status !== 'infected');

export const PUBLICATION_PROBLEMS: Readonly<Record<string, MessageKey>> = {
  VALIDATION_FAILED: 'publication.problem.VALIDATION_FAILED',
  EVIDENCE_LINK: 'publication.problem.EVIDENCE_LINK',
  EVIDENCE_REQUIRED: 'publication.problem.EVIDENCE_REQUIRED',
  NO_OPEN_REVIEW: 'publication.problem.NO_OPEN_REVIEW',
  DUPLICATE_PUBLICATION: 'publication.problem.DUPLICATE_PUBLICATION',
  UNKNOWN_ACCOUNT: 'publication.problem.UNKNOWN_ACCOUNT',
  UNKNOWN_RENDER: 'publication.problem.UNKNOWN_RENDER',
  UNKNOWN_ATTACHMENT: 'publication.problem.UNKNOWN_ATTACHMENT',
  PUBLISH_TIME_TOO_EARLY: 'publication.problem.PUBLISH_TIME_TOO_EARLY',
  NOT_RESCHEDULABLE: 'publication.problem.NOT_RESCHEDULABLE',
  NOT_AWAITING_EVIDENCE: 'publication.problem.NOT_AWAITING_EVIDENCE',
  VERSION_CONFLICT: 'publication.problem.VERSION_CONFLICT',
};
