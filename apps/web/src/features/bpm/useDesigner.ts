'use client';
import {
  validateDesign,
  type Design,
  type DesignEdge,
  type DesignNode,
  type NodeKind,
} from '@lavin/bpmn';
import { addEdge, useEdgesState, useNodesState, type Connection } from '@xyflow/react';
import { useMemo, useState } from 'react';
import { newId, toDesign, toFlow, type FlowEdge, type FlowNode } from './flow.ts';
import type { Selection } from './PropertiesPanel.tsx';

type Selected = { type: 'node' | 'edge'; id: string } | null;

function selectionOf(design: Design, selected: Selected): Selection {
  if (selected?.type === 'node') {
    const node = design.nodes.find((item) => item.id === selected.id);
    const userTasks = design.nodes.filter((item) => item.kind === 'userTask');
    return node ? { type: 'node', node, userTasks } : null;
  }
  const edge = selected ? design.edges.find((item) => item.id === selected.id) : undefined;
  if (!edge) return null;
  const source = design.nodes.find((item) => item.id === edge.source);
  return { type: 'edge', edge, fromGateway: source?.kind === 'exclusiveGateway' };
}

const edgeOf = (item: FlowEdge): DesignEdge =>
  item.data?.edge ?? { id: item.id, source: item.source, target: item.target };

function connected(current: FlowEdge[], connection: Connection): FlowEdge[] {
  const edge = { id: newId('flow'), source: connection.source, target: connection.target };
  return addEdge({ ...connection, id: edge.id, data: { edge } }, current);
}

function patchedNode(item: FlowNode, patch: Partial<DesignNode>): FlowNode {
  const node = { ...item.data.node, ...patch };
  return { ...item, data: { label: patch.name ?? item.data.label, node } };
}

function patchedEdge(item: FlowEdge, patch: Partial<DesignEdge>): FlowEdge {
  const label = patch.name === undefined ? {} : { label: patch.name };
  return { ...item, ...label, data: { edge: { ...edgeOf(item), ...patch } } };
}

/** Canvas state plus the derived design, its validation problems and the edit actions. */
export function useDesigner(initial: Design) {
  const start = useMemo(() => toFlow(initial), [initial]);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(start.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(start.edges);
  const [selected, setSelected] = useState<Selected>(null);
  const [key, setKey] = useState(initial.key);
  const design = toDesign({ ...initial, key }, nodes, edges);
  const isSelected = (id: string) => id === selected?.id;
  return {
    nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    design,
    setKey,
    problems: validateDesign(design),
    selection: selectionOf(design, selected),
    select: setSelected,
    add: (kind: NodeKind, name: string) => {
      const node: DesignNode = { id: newId(kind), kind, name, x: 80, y: 320 };
      setNodes((current) => [
        ...current,
        ...toFlow({ ...initial, nodes: [node], edges: [] }).nodes,
      ]);
    },
    connect: (connection: Connection) => setEdges((current) => connected(current, connection)),
    patchNode: (patch: Partial<DesignNode>) =>
      setNodes((current) =>
        current.map((item) => (isSelected(item.id) ? patchedNode(item, patch) : item)),
      ),
    patchEdge: (patch: Partial<DesignEdge>) =>
      setEdges((current) =>
        current.map((item) => (isSelected(item.id) ? patchedEdge(item, patch) : item)),
      ),
  };
}
