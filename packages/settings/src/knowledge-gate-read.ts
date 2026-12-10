// Reads the tenant's knowledge gate (kept apart from the schema: values.ts imports the catalog,
// which imports the schema).
import {
  KNOWLEDGE_GATE_DEFAULT,
  KNOWLEDGE_GATE_KEY,
  knowledgeGateSchema,
} from './knowledge-gate.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active `eval.knowledge_gate` value, else the default (off). */
export async function readKnowledgeGate(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [KNOWLEDGE_GATE_KEY]);
  const parsed = knowledgeGateSchema.safeParse(values.get(KNOWLEDGE_GATE_KEY)?.value);
  return parsed.success ? parsed.data : KNOWLEDGE_GATE_DEFAULT;
}
