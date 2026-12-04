// Reads the tenant's PBX connection test mode (kept apart: values.ts imports the catalog).
import { CONNECTION_TEST_MODE_KEY, type ConnectionTestMode } from './call-connection-test.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

export async function readConnectionTestMode(
  db: Database,
  tenantId: string,
): Promise<ConnectionTestMode> {
  const values = await activeValues(db, tenantId, 'prod', [CONNECTION_TEST_MODE_KEY]);
  return values.get(CONNECTION_TEST_MODE_KEY)?.value === 'api' ? 'api' : 'gateway';
}
