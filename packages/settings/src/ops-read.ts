// Reads the active operations settings (T-351): log level (applied live by the API) and the OTLP
// endpoint (read once when a process starts). Unset or unreadable values mean the defaults.
import { endpointUrl } from './file-endpoints.ts';
import { NO_TENANT } from './integration-endpoints-read.ts';
import {
  ALERT_CONTACT_KEY,
  alertContactSchema,
  LOG_LEVEL_KEY,
  LOG_LEVELS,
  TELEMETRY_ENDPOINT_KEY,
  type LogLevel,
} from './ops.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export interface OpsSettings {
  logLevel: LogLevel;
  /** null: OTEL_EXPORTER_OTLP_ENDPOINT from `.env` (or no export) applies. */
  telemetryEndpoint: string | null;
}

export async function readOpsSettings(db: Database): Promise<OpsSettings> {
  const keys = [LOG_LEVEL_KEY, TELEMETRY_ENDPOINT_KEY];
  const values = await activeValues(db, NO_TENANT, 'prod', keys);
  const level = values.get(LOG_LEVEL_KEY)?.value;
  const endpoint = endpointUrl.safeParse(values.get(TELEMETRY_ENDPOINT_KEY)?.value);
  return {
    logLevel: LOG_LEVELS.find((known) => known === level) ?? 'info',
    telemetryEndpoint: endpoint.success ? endpoint.data : null,
  };
}

/** The active `ops.alert_contact` addresses (T-412); none when unset or unreadable. */
export async function readAlertContacts(db: Database): Promise<string[]> {
  const values = await activeValues(db, NO_TENANT, 'prod', [ALERT_CONTACT_KEY]);
  const parsed = alertContactSchema.safeParse(values.get(ALERT_CONTACT_KEY)?.value);
  return parsed.success ? parsed.data : [];
}
