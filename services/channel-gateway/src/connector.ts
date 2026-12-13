// The one channel driver contract (ADR-005 §Channel 1, PRD §8.1). A driver answers only for what its
// provider officially offers; everything else throws UNSUPPORTED_CAPABILITY instead of pretending to
// succeed. On top of that, a capability is usable on an account only once it was verified for that
// account (`chnl.account.capabilities.<name>.verified_at`, ADR-005 §Channel 6): unverified = off.
import type { IncomingHttpHeaders } from 'node:http';

export const CAPABILITIES = [
  'text',
  'media',
  'keyboard',
  'webhook',
  'polling',
  'edit',
  'delete',
  'channel_post',
  'statistics',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export class UnsupportedCapabilityError extends Error {
  readonly code = 'UNSUPPORTED_CAPABILITY';
  readonly capability: Capability;
  constructor(capability: Capability) {
    super(`UNSUPPORTED_CAPABILITY: ${capability}`);
    this.capability = capability;
  }
}

export function unsupported(capability: Capability): never {
  throw new UnsupportedCapabilityError(capability);
}

export interface Health {
  up: boolean;
  /** Short reason, never a credential or a token-bearing URL. */
  detail?: string;
}

export interface OutboundText {
  /** Provider recipient: chat id or normalized email address. */
  to: string;
  text: string;
  subject?: string;
  headers?: Record<string, string>;
  /** List-Unsubscribe URL (email marketing). */
  unsubscribeUrl?: string;
  /** The request's idempotency key, for drivers that pass it on (plugins). */
  clientMsgId?: string;
}

export interface OutboundMedia {
  to: string;
  caption?: string;
  file: { name: string; contentType: string; content: Buffer };
  clientMsgId?: string;
}

export interface Sent {
  providerRef: string;
}

/** PRD §8.1, method for method. */
export interface ChannelConnector {
  readonly provider: string;
  connect(): Promise<void>;
  health(): Promise<Health>;
  /** Checks the inbound request's secret before its body is parsed; false = reject. */
  verifyInbound(headers: IncomingHttpHeaders, expectedSecret: string): boolean;
  /** Validates one raw inbound payload; null when it is malformed. */
  receive(raw: unknown): unknown;
  sendText(message: OutboundText): Promise<Sent>;
  sendMedia(message: OutboundMedia): Promise<Sent>;
  listCapabilities(): readonly Capability[];
  refreshCredentials(): Promise<void>;
  /** Milliseconds to wait after a provider rate-limit answer. */
  handleRateLimit(retryAfterSeconds?: number): number;
  disconnect(): Promise<void>;
}

/** The `chnl.account.capabilities` matrix: {"text":{"supported":true,"verified_at":"…"}, …}. */
export type CapabilityMatrix = Partial<
  Record<string, { supported?: boolean; verified_at?: string | null }>
>;

/** Throws UNSUPPORTED_CAPABILITY unless the driver offers it AND it was verified on the account. */
export function requireCapability(
  connector: Pick<ChannelConnector, 'listCapabilities'>,
  matrix: CapabilityMatrix,
  capability: Capability,
): void {
  if (!connector.listCapabilities().includes(capability)) unsupported(capability);
  if (!matrix[capability]?.verified_at) unsupported(capability);
}

/** The UNSUPPORTED_CAPABILITY message when the capability is off on this account, else null. */
export function capabilityRefusal(
  connector: Pick<ChannelConnector, 'listCapabilities'>,
  matrix: CapabilityMatrix,
  capability: Capability,
): string | null {
  try {
    requireCapability(connector, matrix, capability);
    return null;
  } catch (error) {
    if (error instanceof UnsupportedCapabilityError) return error.message;
    throw error;
  }
}

const DEFAULT_RATE_LIMIT_WAIT_S = 30;
const MAX_RATE_LIMIT_WAIT_S = 3600;

export function rateLimitWait(retryAfterSeconds?: number): number {
  const seconds = retryAfterSeconds ?? DEFAULT_RATE_LIMIT_WAIT_S;
  return Math.min(Math.max(seconds, 1), MAX_RATE_LIMIT_WAIT_S) * 1000;
}
