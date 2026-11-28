// The designer's graph model (ADR-002 §6 option A): the subset Lavin supports, independent of any
// canvas library. React Flow nodes/edges map 1:1 to these; export goes through bpmn-moddle.
export type NodeKind =
  | 'start'
  | 'userTask'
  | 'businessRuleTask'
  | 'serviceTask'
  | 'exclusiveGateway'
  | 'timerBoundary'
  | 'end';

export interface DesignNode {
  id: string;
  kind: NodeKind;
  name: string;
  x: number;
  y: number;
  /** userTask: Flowable assignee expression or user id. */
  assignee?: string;
  /** userTask: Keycloak/Lavin group names. */
  candidateGroups?: string[];
  /** timerBoundary: the user task it is attached to and an ISO-8601 duration. */
  attachedTo?: string;
  duration?: string;
  /**
   * timerBoundary: instead of a duration, a variable holding the due instant (BPMN `timeDate`),
   * e.g. `${slaDueAt}` computed on the working calendar by the `sla.due` service task.
   */
  dueDate?: string;
  /** timerBoundary: interrupting (default) or not. */
  cancelActivity?: boolean;
  /** businessRuleTask: key of the DMN decision it evaluates (outputs become process variables). */
  decisionKey?: string;
  /** serviceTask: external-worker topic handled by apps/worker (ADR-002 §7), e.g. `lead.assign`. */
  topic?: string;
}

export interface DesignEdge {
  id: string;
  source: string;
  target: string;
  name?: string;
  /** Flowable/JUEL condition, e.g. `${approved}`; only on edges leaving a gateway. */
  condition?: string;
  /** The gateway's default branch (no condition). */
  isDefault?: boolean;
}

export interface Design {
  /** Process key in Flowable (`BPM-COMPLAINT-01` style keys are mapped to XML ids). */
  key: string;
  name: string;
  nodes: DesignNode[];
  edges: DesignEdge[];
}

const NCNAME = /^[A-Za-z_][\w.-]*$/;
const DURATION = /^P(?=\d|T\d)(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/;
/** A timer may also read its duration from a variable, e.g. `${slaDuration}` set by a decision. */
const DURATION_VARIABLE = /^\$\{[A-Za-z_]\w{0,63}\}$/;
const DECISION_KEY = /^[A-Za-z_][\w-]{0,63}$/;
const TOPIC = /^[a-z][a-z0-9_.-]{0,63}$/;

function nodeErrors(design: Design, node: DesignNode): string[] {
  const errors: string[] = [];
  const incoming = design.edges.filter((edge) => edge.target === node.id).length;
  const outgoing = design.edges.filter((edge) => edge.source === node.id);
  if (!NCNAME.test(node.id)) errors.push(`${node.id}: id is not a valid XML name`);
  if (node.kind === 'start' && incoming)
    errors.push(`${node.id}: a start event has no incoming flow`);
  if (node.kind === 'end' && outgoing.length)
    errors.push(`${node.id}: an end event has no outgoing flow`);
  if (node.kind !== 'start' && node.kind !== 'timerBoundary' && !incoming)
    errors.push(`${node.id}: unreachable`);
  if (node.kind !== 'end' && !outgoing.length)
    errors.push(`${node.id}: dead end (no outgoing flow)`);
  if (node.kind === 'timerBoundary') {
    const host = design.nodes.find((item) => item.id === node.attachedTo);
    if (host?.kind !== 'userTask') errors.push(`${node.id}: timer must be attached to a user task`);
    const duration = node.duration ?? '';
    if (node.dueDate !== undefined) {
      if (!DURATION_VARIABLE.test(node.dueDate) || node.duration !== undefined)
        errors.push(
          `${node.id}: a due date is a variable (\${slaDueAt}) and replaces the duration`,
        );
    } else if (!DURATION.test(duration) && !DURATION_VARIABLE.test(duration))
      errors.push(`${node.id}: duration must be ISO-8601 (PT4H) or a variable (\${slaDuration})`);
  }
  if (node.kind === 'businessRuleTask' && !DECISION_KEY.test(node.decisionKey ?? ''))
    errors.push(`${node.id}: a decision task needs a decision key`);
  if (node.kind === 'serviceTask' && !TOPIC.test(node.topic ?? ''))
    errors.push(`${node.id}: a service task needs a worker topic`);
  if (node.kind === 'exclusiveGateway' && outgoing.length > 1) {
    const unconditioned = outgoing.filter((edge) => !edge.condition && !edge.isDefault);
    if (unconditioned.length)
      errors.push(`${node.id}: every branch needs a condition or must be the default`);
    if (outgoing.filter((edge) => edge.isDefault).length > 1)
      errors.push(`${node.id}: only one default branch`);
  }
  return errors;
}

/** Problems that would make the process undeployable or ambiguous; empty when valid. */
export function validateDesign(design: Design): string[] {
  const errors: string[] = [];
  if (!NCNAME.test(design.key)) errors.push('process key is not a valid XML name');
  const ids = new Set<string>();
  for (const item of [...design.nodes, ...design.edges]) {
    if (ids.has(item.id)) errors.push(`${item.id}: duplicate id`);
    ids.add(item.id);
  }
  if (design.nodes.filter((node) => node.kind === 'start').length !== 1)
    errors.push('exactly one start event');
  if (!design.nodes.some((node) => node.kind === 'end')) errors.push('at least one end event');
  for (const edge of design.edges) {
    if (
      !design.nodes.some((node) => node.id === edge.source) ||
      !design.nodes.some((node) => node.id === edge.target)
    )
      errors.push(`${edge.id}: connects unknown nodes`);
  }
  for (const node of design.nodes) errors.push(...nodeErrors(design, node));
  return errors;
}
