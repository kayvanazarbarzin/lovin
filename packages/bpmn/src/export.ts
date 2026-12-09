// Files under workflows/ (ADR-002): every P0 process as BPMN 2.0 XML and every P0 decision table as
// DMN 1.3, generated from the designer models so the two never drift (checked by a unit test).
import { campaignApproval } from './campaign.ts';
import { complaintSeverity, discountApproval, leadRouting } from './decisions.ts';
import { toDmnXml } from './dmn.ts';
import { P0_PROCESSES } from './processes.ts';
import { contentApproval, supportComplaint } from './samples.ts';
import { toBpmnXml } from './xml.ts';

export const PROCESS_FILES = [...P0_PROCESSES, supportComplaint, contentApproval, campaignApproval];
export const DECISION_FILES = [complaintSeverity(), leadRouting, discountApproval];

/** Relative path under the repository root → file content. */
export async function workflowFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const design of PROCESS_FILES)
    files.set(`workflows/bpmns/${design.key}.bpmn20.xml`, await toBpmnXml(design));
  for (const table of DECISION_FILES)
    files.set(`workflows/dmn/${table.key}.dmn`, await toDmnXml(table));
  return files;
}
