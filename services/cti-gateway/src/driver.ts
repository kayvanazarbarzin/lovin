// PBX-neutral contract (ADR-005 §CTI 2, CTI-010): the gateway and the call store only see these
// normalized events and actions, so a non-Asterisk PBX is a new driver, not a CRM/BPM change.
import type { CallEvent, ChannelSnapshot } from './calls.ts';

export interface PbxEventHandlers {
  onEvent(event: CallEvent): Promise<void>;
  /** After every (re)connect, before newer events: the PBX does not replay what was missed. */
  onResync(live: ChannelSnapshot[]): Promise<void>;
  onState?(state: 'connected' | 'disconnected'): void;
}

export interface QueueStatus {
  queue: string;
  waiting: number;
  members: { name: string; status: string; paused: boolean }[];
}

export interface AgentState {
  extension: string;
  /** PBX device state text, e.g. `Idle`, `InUse`, `Ringing`, `Unavailable`. */
  status: string;
}

/** Dynamic queue members (T-520): a capability, absent when the PBX driver cannot do it. */
export interface QueueMemberControl {
  /** Adds the extension to the queue with this penalty, or sets the penalty if it is a member. */
  setMember(request: { queue: string; extension: string; penalty: number }): Promise<void>;
  removeMember(request: { queue: string; extension: string }): Promise<void>;
}

export type MonitorMode = 'listen' | 'whisper' | 'barge';

/** Supervisor monitor (T-521): rings the supervisor's extension, then joins the agent's call. */
export type CallMonitor = (request: {
  extension: string;
  agentExtension: string;
  mode: MonitorMode;
  context: string;
}) => Promise<void>;

export interface PbxDriver {
  /** Starts the event connection; one subscription per driver. */
  subscribeEvents(handlers: PbxEventHandlers): void;
  /** Rings `extension` first, then dials `number` (needs the control account). `id`, the dial
   * request's, becomes the call's linkedid where the PBX lets the caller name it (Asterisk), so the
   * recorded call takes the request's record (T-606). */
  originate(request: {
    extension: string;
    number: string;
    context: string;
    id?: string;
  }): Promise<void>;
  transfer(request: { channel: string; extension: string; context: string }): Promise<void>;
  hangup(request: { channel: string }): Promise<void>;
  getQueueStatus(queue?: string): Promise<QueueStatus[]>;
  getAgentState(request: { extension: string; context: string }): Promise<AgentState>;
  health(): { connected: boolean; connects: number };
  stop(): Promise<void>;
  /** Capability (T-520): skill-based queue members; absent → PBX_CAPABILITY_MISSING. */
  queueMembers?: QueueMemberControl | undefined;
  /** Capability (T-521): listen / whisper / barge; absent → PBX_CAPABILITY_MISSING. */
  monitor?: CallMonitor | undefined;
}

/** Call control was asked of a connection that has no control (write=originate) account. */
export class PbxControlUnavailableError extends Error {
  constructor() {
    super('PBX connection has no control account');
    this.name = 'PbxControlUnavailableError';
  }
}

/** The connection's PBX driver lacks a capability a request needs (code PBX_CAPABILITY_MISSING). */
export class PbxCapabilityMissingError extends Error {
  readonly code = 'PBX_CAPABILITY_MISSING';
  constructor(capability: string) {
    super(`PBX driver has no ${capability} capability`);
    this.name = 'PbxCapabilityMissingError';
  }
}
