'use client';
import { toBpmnXml, type Design, type NodeKind } from '@lavin/bpmn';
import { type MessageKey } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { Background, Controls, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { PropertiesPanel } from './PropertiesPanel.tsx';
import { useDesigner } from './useDesigner.ts';
import { WorkflowActions, type WorkflowSource } from './WorkflowActions.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

const PALETTE: [NodeKind, MessageKey][] = [
  ['userTask', 'bpm.designer.addUserTask'],
  ['businessRuleTask', 'bpm.designer.addDecisionTask'],
  ['serviceTask', 'bpm.designer.addServiceTask'],
  ['exclusiveGateway', 'bpm.designer.addGateway'],
  ['timerBoundary', 'bpm.designer.addTimer'],
  ['end', 'bpm.designer.addEnd'],
];

function download(name: string, xml: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([xml], { type: 'text/xml' }));
  link.download = `${name}.bpmn20.xml`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function Toolbar({ state }: { state: ReturnType<typeof useDesigner> }) {
  const t = useT();
  const exportXml = async () => download(state.design.key, await toBpmnXml(state.design));
  return (
    <div className="flex flex-wrap gap-2 border-b border-line bg-surface p-2">
      {PALETTE.map(([kind, label]) => (
        <Button key={kind} size="sm" variant="secondary" onClick={() => state.add(kind, t(label))}>
          {t(label)}
        </Button>
      ))}
      <Button
        size="sm"
        variant="secondary"
        className="ms-auto"
        disabled={state.problems.length > 0}
        onClick={exportXml}
      >
        {t('bpm.designer.export')}
      </Button>
    </div>
  );
}

function Status({ problems }: { problems: string[] }) {
  const t = useT();
  const text = problems.length
    ? `${t('bpm.designer.problems', { count: problems.length })}: ${problems.join(' · ')}`
    : t('bpm.designer.valid');
  return (
    <p
      role="status"
      className={`p-2 text-sm ${problems.length ? 'text-danger-600' : 'text-success-600'}`}
    >
      {text}
    </p>
  );
}

function Canvas({ state }: { state: ReturnType<typeof useDesigner> }) {
  const t = useT();
  return (
    <div dir="ltr" className="flex-1 max-md:h-[60vh] max-md:flex-none">
      <ReactFlow
        ariaLabelConfig={{
          'controls.ariaLabel': t('bpm.designer.controls'),
          'controls.zoomIn.ariaLabel': t('bpm.designer.zoomIn'),
          'controls.zoomOut.ariaLabel': t('bpm.designer.zoomOut'),
          'controls.fitView.ariaLabel': t('bpm.designer.fitView'),
          'controls.interactive.ariaLabel': t('bpm.designer.lock'),
        }}
        nodes={state.nodes}
        edges={state.edges}
        onNodesChange={state.onNodesChange}
        onEdgesChange={state.onEdgesChange}
        onConnect={state.connect}
        onNodeClick={(_event, node) => state.select({ type: 'node', id: node.id })}
        onEdgeClick={(_event, edge) => state.select({ type: 'edge', id: edge.id })}
        onPaneClick={() => state.select(null)}
        fitView
      >
        <Background />
        <Controls />
      </ReactFlow>
    </div>
  );
}

const bpmnSource = (design: Design): WorkflowSource => ({
  key: design.key,
  kind: 'bpmn',
  xml: () => toBpmnXml(design, { draft: true }),
  design,
  samples: '{"approved":true}',
});

/** ADR-002 §6 option A: React Flow canvas over the @lavin/bpmn model; export is BPMN 2.0 + DI. */
export function Designer({ initial, canSubmit }: { initial: Design; canSubmit: boolean }) {
  const state = useDesigner(initial);
  return (
    <div className="flex overflow-hidden rounded-control border border-line max-md:flex-col md:h-[70vh]">
      <div className="flex flex-1 flex-col">
        <Toolbar state={state} />
        <WorkflowActions
          source={bpmnSource(state.design)}
          setKey={state.setKey}
          canSubmit={canSubmit}
          hasProblems={state.problems.length > 0}
        />
        <Canvas state={state} />
        <Status problems={state.problems} />
      </div>
      <PropertiesPanel
        selection={state.selection}
        onNode={state.patchNode}
        onEdge={state.patchEdge}
      />
    </div>
  );
}
