// Design → BPMN 2.0 XML with diagram interchange (DI), via bpmn-moddle (MIT). Flowable task
// attributes go in the `flowable:` namespace; the output is plain BPMN any engine can read.
// bpmn-moddle ships no types for its entry point; packages that compile this file need the shim.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- script .d.ts for an untyped module
/// <reference path="./bpmn-moddle.d.ts" />
import { BpmnModdle } from 'bpmn-moddle';
import { validateDesign, type Design, type DesignEdge, type DesignNode } from './design.ts';

const FLOWABLE = 'http://flowable.org/bpmn';
const SIZE: Record<DesignNode['kind'], { width: number; height: number }> = {
  start: { width: 36, height: 36 },
  end: { width: 36, height: 36 },
  timerBoundary: { width: 36, height: 36 },
  userTask: { width: 120, height: 80 },
  businessRuleTask: { width: 120, height: 80 },
  serviceTask: { width: 120, height: 80 },
  exclusiveGateway: { width: 50, height: 50 },
};
const TYPE: Record<DesignNode['kind'], string> = {
  start: 'bpmn:StartEvent',
  end: 'bpmn:EndEvent',
  timerBoundary: 'bpmn:BoundaryEvent',
  userTask: 'bpmn:UserTask',
  businessRuleTask: 'bpmn:ServiceTask',
  serviceTask: 'bpmn:ServiceTask',
  exclusiveGateway: 'bpmn:ExclusiveGateway',
};

type Moddle = InstanceType<typeof BpmnModdle>;
// bpmn-moddle elements are dynamic objects; this file is the only place that touches them.
type Element = Record<string, unknown> & { $attrs: Record<string, string> };

/** Flowable's DMN task: a service task of type `dmn` naming the decision to evaluate. */
function decisionTask(moddle: Moddle, element: Element, decisionKey: string) {
  element.$attrs['flowable:type'] = 'dmn';
  const value = moddle.createAny('flowable:string', FLOWABLE, { $body: decisionKey });
  const field = moddle.createAny('flowable:field', FLOWABLE, {
    name: 'decisionTableReferenceKey',
    $children: [value],
  });
  element['extensionElements'] = moddle.create('bpmn:ExtensionElements', { values: [field] });
}

function flowNode(moddle: Moddle, node: DesignNode, byId: Map<string, Element>): Element {
  const element = moddle.create(TYPE[node.kind], {
    id: node.id,
    name: node.name,
  }) as unknown as Element;
  if (node.kind === 'userTask') {
    if (node.assignee) element.$attrs['flowable:assignee'] = node.assignee;
    if (node.candidateGroups?.length)
      element.$attrs['flowable:candidateGroups'] = node.candidateGroups.join(',');
  }
  if (node.kind === 'businessRuleTask') decisionTask(moddle, element, node.decisionKey ?? '');
  if (node.kind === 'serviceTask') {
    // Flowable external worker (REST pull): no Java code in the engine (ADR-002 §7).
    element.$attrs['flowable:type'] = 'external-worker';
    element.$attrs['flowable:topic'] = node.topic ?? '';
  }
  if (node.kind === 'timerBoundary') {
    const body = moddle.create('bpmn:FormalExpression', { body: node.dueDate ?? node.duration });
    const timer = node.dueDate ? { timeDate: body } : { timeDuration: body };
    element['eventDefinitions'] = [moddle.create('bpmn:TimerEventDefinition', timer)];
    element['attachedToRef'] = byId.get(node.attachedTo ?? '');
    element['cancelActivity'] = node.cancelActivity ?? true;
  }
  return element;
}

function sequenceFlow(moddle: Moddle, edge: DesignEdge, byId: Map<string, Element>): Element {
  const flow = moddle.create('bpmn:SequenceFlow', {
    id: edge.id,
    ...(edge.name ? { name: edge.name } : {}),
    sourceRef: byId.get(edge.source),
    targetRef: byId.get(edge.target),
  }) as unknown as Element;
  if (edge.condition) {
    flow['conditionExpression'] = moddle.create('bpmn:FormalExpression', { body: edge.condition });
  }
  return flow;
}

function center(node: DesignNode) {
  const size = SIZE[node.kind];
  return { x: node.x + size.width / 2, y: node.y + size.height / 2 };
}

function diagram(moddle: Moddle, design: Design, process: Element, byId: Map<string, Element>) {
  const nodes = new Map(design.nodes.map((node) => [node.id, node]));
  const shapes = design.nodes.map((node) =>
    moddle.create('bpmndi:BPMNShape', {
      id: `${node.id}_di`,
      bpmnElement: byId.get(node.id),
      bounds: moddle.create('dc:Bounds', { x: node.x, y: node.y, ...SIZE[node.kind] }),
    }),
  );
  const edges = design.edges.map((edge) =>
    moddle.create('bpmndi:BPMNEdge', {
      id: `${edge.id}_di`,
      bpmnElement: byId.get(edge.id),
      waypoint: [nodes.get(edge.source), nodes.get(edge.target)].map((node) =>
        moddle.create('dc:Point', node ? center(node) : { x: 0, y: 0 }),
      ),
    }),
  );
  const plane = moddle.create('bpmndi:BPMNPlane', {
    id: `${design.key}_plane`,
    bpmnElement: process,
    planeElement: [...shapes, ...edges],
  });
  return moddle.create('bpmndi:BPMNDiagram', { id: `${design.key}_diagram`, plane });
}

/** Draft serialization preserves incomplete graphs for later validation. */
export async function toBpmnXml(
  design: Design,
  options: { draft?: boolean } = {},
): Promise<string> {
  if (!options.draft) {
    const errors = validateDesign(design);
    if (errors.length) throw new Error('invalid design: ' + errors.join('; '));
  }
  const moddle = new BpmnModdle();
  const byId = new Map<string, Element>();
  for (const node of design.nodes.filter((item) => item.kind !== 'timerBoundary'))
    byId.set(node.id, flowNode(moddle, node, byId));
  for (const node of design.nodes.filter((item) => item.kind === 'timerBoundary'))
    byId.set(node.id, flowNode(moddle, node, byId));
  for (const edge of design.edges) byId.set(edge.id, sequenceFlow(moddle, edge, byId));
  for (const edge of design.edges.filter((item) => item.isDefault)) {
    const gateway = byId.get(edge.source);
    if (gateway) gateway['default'] = byId.get(edge.id);
  }
  const process = moddle.create('bpmn:Process', {
    id: design.key,
    name: design.name,
    isExecutable: true,
    flowElements: [...byId.values()],
  }) as unknown as Element;
  const definitions = moddle.create('bpmn:Definitions', {
    id: `${design.key}_definitions`,
    targetNamespace: 'https://lavin.local/bpmn',
    rootElements: [process],
    diagrams: [diagram(moddle, design, process, byId)],
  }) as unknown as Element;
  definitions.$attrs['xmlns:flowable'] = FLOWABLE;
  const { xml } = await moddle.toXML(definitions as never, { format: true });
  return xml;
}
