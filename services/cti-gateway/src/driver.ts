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

export interface PbxDriver {
  /** Starts the event connection; one subscription per driver. */
  subscribeEvents(handlers: PbxEventHandlers): void;
  /** Rings `extension` first, then dials `number` (needs the control account). */
  originate(request: { extension: string; number: string; context: string }): Promise<void>;
  transfer(request: { channel: string; extension: string; context: string }): Promise<void>;
  hangup(request: { channel: string }): Promise<void>;
  getQueueStatus(queue?: string): Promise<QueueStatus[]>;
  getAgentState(request: { extension: string; context: string }): Promise<AgentState>;
  health(): { connected: boolean; connects: number };
  stop(): Promise<void>;
}

/** Call control was asked of a connection that has no control (write=originate) account. */
export class PbxControlUnavailableError extends Error {
  constructor() {
    super('PBX connection has no control account');
    this.name = 'PbxControlUnavailableError';
  }
}
