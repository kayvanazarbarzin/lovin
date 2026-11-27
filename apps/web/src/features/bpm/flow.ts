// Design ⇄ React Flow. The canvas keeps BPMN's left-to-right coordinates (diagrams are exchanged
// with other tools); only the surrounding panels follow the page direction.
import type { Design, DesignEdge, DesignNode, NodeKind } from '@lavin/bpmn';
import type { Edge, Node } from '@xyflow/react';

export type FlowNode = Node<{ label: string; node: DesignNode }>;
export type FlowEdge = Edge<{ edge: DesignEdge }>;

const STYLE: Record<NodeKind, string> = {
  start: 'rounded-full border-2 border-success-600 w-12 h-12',
  end: 'rounded-full border-4 border-danger-600 w-12 h-12',
  timerBoundary: 'rounded-full border-2 border-dashed border-brand-600 w-12 h-12',
  userTask: 'rounded-control border border-line bg-surface w-36 min-h-16',
  businessRuleTask:
    'rounded-control border border-dashed border-brand-600 bg-surface w-36 min-h-16',
  serviceTask: 'rounded-control border-2 border-ink bg-surface w-36 min-h-16',
  exclusiveGateway: 'rotate-45 border-2 border-ink w-12 h-12',
};

export function toFlow(design: Design): { nodes: FlowNode[]; edges: FlowEdge[] } {
  return {
    nodes: design.nodes.map((node) => ({
      id: node.id,
      position: { x: node.x, y: node.y },
      data: { label: node.name, node },
      className: `text-xs flex items-center justify-center ${STYLE[node.kind]}`,
      ...(node.kind === 'start'
        ? { type: 'input' }
        : node.kind === 'end'
          ? { type: 'output' }
          : {}),
    })),
    edges: design.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.name ? { label: edge.name } : {}),
      data: { edge },
    })),
  };
}

export function toDesign(
  base: Pick<Design, 'key' | 'name'>,
  nodes: FlowNode[],
  edges: FlowEdge[],
): Design {
  return {
    ...base,
    nodes: nodes.map((item) => ({
      ...item.data.node,
      name: item.data.label,
      x: Math.round(item.position.x),
      y: Math.round(item.position.y),
    })),
    edges: edges.map((item) => ({
      ...(item.data?.edge ?? { id: item.id, source: item.source, target: item.target }),
      id: item.id,
      source: item.source,
      target: item.target,
    })),
  };
}

let counter = 0;
/** Short unique XML-safe id, e.g. `userTask_3k9x`. */
export function newId(kind: string): string {
  counter++;
  return `${kind}_${Date.now().toString(36).slice(-4)}${counter}`;
}
