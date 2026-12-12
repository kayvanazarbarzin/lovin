// Options of the gateway server, apart from server.ts so the route files can share them without a
// dependency cycle.
import type { VerifyServiceToken } from './auth.ts';
import type { GatewayDeps } from './gateway.ts';

export interface SttOptions {
  /** The directory shared with the STT runner (STT_JOBS_DIR). */
  jobsDir: string;
  /** How long a job may queue and run, in ms (STT_WAIT_SECONDS; default 1 h). */
  waitMs?: number;
  /** Longest accepted audio in seconds (STT_MAX_SECONDS; default 2 h). */
  maxSeconds?: number;
  pollMs?: number;
}

export interface ServerOptions extends GatewayDeps {
  verify: VerifyServiceToken;
  /** Upper bound for one upstream call (CPU chat can take minutes). */
  timeoutMs?: number;
  onError?: (error: unknown) => void;
  /** The release shown on the system status page (LAVIN_VERSION, T-351). */
  version?: string | null;
  /** The STT runner's job directory (T-517); absent → `/v1/transcribe` answers 503. */
  stt?: SttOptions;
}
