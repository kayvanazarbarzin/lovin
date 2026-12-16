// The ERP session and the audited call wrapper shared by reads (T-509) and writes (T-553): logs in
// when the definition says so, else Basic, a fixed header or nothing. Each outbound call reports to
// `onCall` once, after it; a failure throws `ErpCallError` carrying only the step and a short code —
// never a URL, body or secret.
import {
  checkedAnswer,
  parseJson,
  templateCall,
  TemplateCallError,
  textAt,
  type TemplateRequest,
  type Values,
} from '@lavin/http';
import type { ErpEntity, ErpHttpDefinition } from '@lavin/settings';
import { parseXml } from './xml.ts';

const MAX_ANSWER = 4 * 1024 * 1024;

export class ErpCallError extends Error {}

export interface ErpCall {
  step: ErpEntity | 'login' | 'write_customer' | 'write_proforma';
  page: number;
  ok: boolean;
  items: number;
  /** A short code such as `customer failed: 401`; null on success. */
  detail: string | null;
}

export interface ErpCallOptions {
  internalHosts?: readonly string[] | undefined;
  timeoutMs?: number | undefined;
  onCall: (call: ErpCall) => Promise<void>;
}

export interface Session {
  values: Values;
  header: { name: string; value: string } | null;
}

/** The secrets that are set, as template values. */
function secretValues(definition: ErpHttpDefinition): Values {
  return Object.fromEntries(
    Object.entries(definition.secrets).filter((entry): entry is [string, string] => !!entry[1]),
  );
}

export const parserOf = (answer: 'json' | 'xml') => (answer === 'xml' ? parseXml : parseJson);

const detailOf = (error: unknown, step: string) =>
  error instanceof TemplateCallError || error instanceof ErpCallError
    ? error.message
    : `${step} failed`;

export async function logged<T extends unknown[]>(
  options: ErpCallOptions,
  where: { step: ErpCall['step']; page: number },
  run: () => Promise<T>,
): Promise<T> {
  try {
    const result = await run();
    await options.onCall({ ...where, ok: true, items: result.length, detail: null });
    return result;
  } catch (error) {
    const detail = detailOf(error, where.step);
    await options.onCall({ ...where, ok: false, items: 0, detail });
    throw new ErpCallError(detail);
  }
}

export const callOptions = (options: ErpCallOptions) => ({
  internalHosts: options.internalHosts,
  timeoutMs: options.timeoutMs,
  maxAnswerBytes: MAX_ANSWER,
});

async function loginSession(definition: ErpHttpDefinition, options: ErpCallOptions) {
  const auth = definition.auth;
  if (auth.mode !== 'login') throw new Error('not a login');
  const values = secretValues(definition);
  let session: string | null = null;
  await logged(options, { step: 'login', page: 1 }, async () => {
    const answer = await templateCall(
      'login',
      { request: auth.request, values },
      callOptions(options),
    );
    const parsed = checkedAnswer('login', { request: auth.request, answer }, parserOf(auth.answer));
    session =
      auth.session.from === 'cookie'
        ? answer.cookies.join('; ')
        : textAt(parsed, auth.session.path);
    if (!session) throw new ErpCallError('login failed: no session');
    return [];
  });
  return { values: { ...values, session: session ?? '' }, header: auth.header };
}

export async function sessionFor(
  definition: ErpHttpDefinition,
  options: ErpCallOptions,
): Promise<Session> {
  const auth = definition.auth;
  const values = secretValues(definition);
  if (auth.mode === 'login') return loginSession(definition, options);
  if (auth.mode === 'header') return { values, header: auth.header };
  if (auth.mode === 'none') return { values, header: null };
  const pair = `${definition.secrets.username ?? ''}:${definition.secrets.password ?? ''}`;
  const basic = `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
  return { values, header: { name: 'Authorization', value: basic } };
}

export function withHeader(request: TemplateRequest, header: Session['header']): TemplateRequest {
  return header
    ? { ...request, headers: { ...request.headers, [header.name]: header.value } }
    : request;
}
