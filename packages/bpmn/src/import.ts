// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- script declarations for bpmn-moddle
/// <reference path="./bpmn-moddle.d.ts" />
import { BpmnModdle } from 'bpmn-moddle';
import { validCondition } from './conditions.ts';
import {
  validateDesign,
  type Design,
  type DesignEdge,
  type DesignNode,
  type NodeKind,
} from './design.ts';

type Element = Record<string, unknown>;
const object = (value: unknown): Element =>
  typeof value === 'object' && value !== null ? (value as Element) : {};
const elements = (value: unknown): Element[] => (Array.isArray(value) ? value.map(object) : []);
const string = (value: unknown) => (typeof value === 'string' ? value : '');
const reference = (element: Element, key: string) => string(object(element[key])['id']);
// A user or group id, or one process variable as an expression (e.g. `${lavinWriterId}`).
const IDENTITY = /^(?:[\w.@-]{1,100}|\$\{[A-Za-z]\w{0,60}\})$/;
const ELEMENT_ID = /^[A-Za-z_][\w.-]{0,119}$/;
const DECISION_KEY = /^[A-Za-z_][\w-]{0,63}$/;
const TOPIC = /^[a-z][a-z0-9_.-]{0,63}$/;
const TYPES = new Map<string, NodeKind>([
  ['bpmn:StartEvent', 'start'],
  ['bpmn:EndEvent', 'end'],
  ['bpmn:UserTask', 'userTask'],
  ['bpmn:ServiceTask', 'businessRuleTask'],
  ['bpmn:ExclusiveGateway', 'exclusiveGateway'],
  ['bpmn:BoundaryEvent', 'timerBoundary'],
]);

function requireSupported(supported: boolean): asserts supported {
  if (!supported) throw new Error('UNSUPPORTED_BPMN');
}

function literalName(element: Element) {
  const value = string(element['name']);
  requireSupported(value.length <= 255 && !/[$#]\{/.test(value));
  return value;
}

function elementId(element: Element) {
  const id = string(element['id']);
  requireSupported(ELEMENT_ID.test(id));
  return id;
}

function userTask(node: Element) {
  const attrs = object(node['$attrs']);
  const assignee = string(attrs['flowable:assignee']);
  const candidateGroups = string(attrs['flowable:candidateGroups']).split(',').filter(Boolean);
  requireSupported(!assignee || IDENTITY.test(assignee));
  requireSupported(
    candidateGroups.length <= 20 && candidateGroups.every((group) => IDENTITY.test(group)),
  );
  requireSupported(
    Object.keys(attrs).every(
      (key) => key === 'flowable:assignee' || key === 'flowable:candidateGroups',
    ),
  );
  return { ...(assignee ? { assignee } : {}), candidateGroups };
}

/** Flowable DMN task: `flowable:type="dmn"` and exactly one `decisionTableReferenceKey` field. */
function decisionTask(element: Element) {
  const attrs = object(element['$attrs']);
  requireSupported(Object.keys(attrs).length === 1 && attrs['flowable:type'] === 'dmn');
  const values = elements(object(element['extensionElements'])['values']);
  const field = values[0] ?? {};
  requireSupported(
    values.length === 1 &&
      field['$type'] === 'flowable:field' &&
      field['name'] === 'decisionTableReferenceKey',
  );
  const children = elements(field['$children']);
  const value = children[0] ?? {};
  requireSupported(children.length === 1 && value['$type'] === 'flowable:string');
  const decisionKey = string(value['$body']).trim();
  requireSupported(DECISION_KEY.test(decisionKey));
  return { decisionKey };
}

/** Service tasks are DMN tasks or external-worker tasks, told apart by `flowable:type`. */
function kindOf(element: Element): NodeKind | undefined {
  const kind = TYPES.get(string(element['$type']));
  const type = object(element['$attrs'])['flowable:type'];
  if (kind !== 'businessRuleTask') return kind;
  return type === 'dmn'
    ? 'businessRuleTask'
    : type === 'external-worker'
      ? 'serviceTask'
      : undefined;
}

function workerTask(element: Element) {
  const attrs = object(element['$attrs']);
  const topic = string(attrs['flowable:topic']);
  requireSupported(Object.keys(attrs).length === 2 && TOPIC.test(topic));
  return { topic };
}

function readNode(element: Element, index: number): DesignNode {
  const kind = kindOf(element);
  requireSupported(
    kind !== undefined &&
      (kind === 'businessRuleTask' || !element['extensionElements']) &&
      !element['loopCharacteristics'],
  );
  const node = {
    kind,
    id: elementId(element),
    name: literalName(element),
    x: index * 150,
    y: 80,
  };
  const definitions = elements(element['eventDefinitions']);
  if (kind === 'timerBoundary') {
    const timer = definitions[0];
    requireSupported(definitions.length === 1 && timer?.['$type'] === 'bpmn:TimerEventDefinition');
    const when = timer['timeDate']
      ? { dueDate: string(object(timer['timeDate'])['body']) }
      : { duration: string(object(timer['timeDuration'])['body']) };
    return {
      ...node,
      attachedTo: reference(element, 'attachedToRef'),
      ...when,
      cancelActivity: element['cancelActivity'] !== false,
    };
  }
  requireSupported(definitions.length === 0);
  if (kind === 'businessRuleTask') return { ...node, ...decisionTask(element) };
  if (kind === 'serviceTask') return { ...node, ...workerTask(element) };
  return kind === 'userTask' ? { ...node, ...userTask(element) } : node;
}

function readEdge(element: Element, defaults: Set<string>): DesignEdge {
  const id = elementId(element);
  const condition = string(object(element['conditionExpression'])['body']);
  const isDefault = defaults.has(id);
  requireSupported(
    !element['extensionElements'] &&
      (!condition || (condition.length <= 300 && validCondition(condition) && !isDefault)),
  );
  return {
    id,
    source: reference(element, 'sourceRef'),
    target: reference(element, 'targetRef'),
    name: literalName(element),
    ...(condition ? { condition } : {}),
    isDefault,
  };
}

function readDesign(process: Element): Design {
  const flows = elements(process['flowElements']);
  requireSupported(flows.length <= 250 && !process['extensionElements']);
  const edge = (element: Element) => element['$type'] === 'bpmn:SequenceFlow';
  const nodes = flows.filter((element) => !edge(element));
  const defaults = new Set(nodes.map((node) => reference(node, 'default')).filter(Boolean));
  const design = {
    key: string(process['id']),
    name: literalName(process),
    nodes: nodes.map(readNode),
    edges: flows.filter(edge).map((element) => readEdge(element, defaults)),
  };
  for (const node of design.nodes) {
    if (node.kind === 'exclusiveGateway') continue;
    const exits = design.edges.filter((item) => item.source === node.id);
    requireSupported(exits.length <= 1 && !exits.some((item) => item.condition || item.isDefault));
  }
  return design;
}

/** Parses the supported subset. Callers deploy only freshly generated XML from this model. */
export async function fromWorkflowXml(xml: string, key: string): Promise<Design> {
  requireSupported(!/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml));
  const parsed = await new BpmnModdle().fromXML(xml).catch(() => {
    throw new Error('INVALID_BPMN');
  });
  const roots = elements(object(parsed.rootElement)['rootElements']);
  const process = roots[0];
  requireSupported(
    parsed.warnings.length === 0 && roots.length === 1 && process?.['$type'] === 'bpmn:Process',
  );
  requireSupported(process['id'] === key);
  const design = readDesign(process);
  if (validateDesign(design).length) throw new Error('INVALID_BPMN');
  return design;
}
