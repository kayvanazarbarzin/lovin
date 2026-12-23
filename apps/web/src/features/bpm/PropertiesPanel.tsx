'use client';
import type { DesignEdge, DesignNode } from '@lavin/bpmn';
import { Input } from '@lavin/ui';
import { useT } from '../shell/LocaleProvider.tsx';

export type Selection =
  | { type: 'node'; node: DesignNode; userTasks: DesignNode[] }
  | { type: 'edge'; edge: DesignEdge; fromGateway: boolean }
  | null;

interface Props {
  selection: Selection;
  onNode: (patch: Partial<DesignNode>) => void;
  onEdge: (patch: Partial<DesignEdge>) => void;
}

type NodeProps = { node: DesignNode; onNode: Props['onNode'] };

function UserTaskFields({ node, onNode }: NodeProps) {
  const t = useT();
  const groups = (value: string) =>
    value
      .split(',')
      .map((group) => group.trim())
      .filter(Boolean);
  return (
    <>
      <Input
        label={t('bpm.field.assignee')}
        value={node.assignee ?? ''}
        onChange={(event) => onNode({ assignee: event.target.value })}
      />
      <Input
        label={t('bpm.field.candidateGroups')}
        value={(node.candidateGroups ?? []).join(',')}
        onChange={(event) => onNode({ candidateGroups: groups(event.target.value) })}
      />
    </>
  );
}

function TimerFields({ node, onNode, userTasks }: NodeProps & { userTasks: DesignNode[] }) {
  const t = useT();
  // A timer either waits a duration or until a computed due date (`${slaDueAt}`, T-121).
  const byDate = node.dueDate !== undefined;
  return (
    <>
      <Input
        label={t('bpm.field.duration')}
        dir="ltr"
        value={(byDate ? node.dueDate : node.duration) ?? ''}
        onChange={(event) =>
          onNode(byDate ? { dueDate: event.target.value } : { duration: event.target.value })
        }
      />
      <label className="flex flex-col gap-1 text-sm font-medium">
        {t('bpm.field.attachedTo')}
        <select
          className="h-10 rounded-control border border-line bg-surface px-3"
          value={node.attachedTo ?? ''}
          onChange={(event) => onNode({ attachedTo: event.target.value })}
        >
          <option value="" />
          {userTasks.map((task) => (
            <option key={task.id} value={task.id}>
              {task.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

function NodeFields({ node, userTasks, onNode }: NodeProps & { userTasks: DesignNode[] }) {
  const t = useT();
  return (
    <>
      <Input
        label={t('bpm.field.name')}
        value={node.name}
        onChange={(event) => onNode({ name: event.target.value })}
      />
      {node.kind === 'userTask' ? <UserTaskFields node={node} onNode={onNode} /> : null}
      {node.kind === 'serviceTask' ? (
        <Input
          label={t('bpm.field.topic')}
          value={node.topic ?? ''}
          dir="ltr"
          onChange={(event) => onNode({ topic: event.target.value })}
        />
      ) : null}
      {node.kind === 'businessRuleTask' ? (
        <Input
          label={t('bpm.field.decisionKey')}
          value={node.decisionKey ?? ''}
          dir="ltr"
          onChange={(event) => onNode({ decisionKey: event.target.value })}
        />
      ) : null}
      {node.kind === 'timerBoundary' ? (
        <TimerFields node={node} onNode={onNode} userTasks={userTasks} />
      ) : null}
    </>
  );
}

function EdgeFields({
  edge,
  fromGateway,
  onEdge,
}: {
  edge: DesignEdge;
  fromGateway: boolean;
  onEdge: Props['onEdge'];
}) {
  const t = useT();
  return (
    <>
      <Input
        label={t('bpm.field.name')}
        value={edge.name ?? ''}
        onChange={(event) => onEdge({ name: event.target.value })}
      />
      {fromGateway ? (
        <>
          <Input
            label={t('bpm.field.condition')}
            dir="ltr"
            placeholder="${approved}"
            value={edge.condition ?? ''}
            onChange={(event) => onEdge({ condition: event.target.value })}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={edge.isDefault ?? false}
              onChange={(event) => onEdge({ isDefault: event.target.checked })}
            />
            {t('bpm.field.default')}
          </label>
        </>
      ) : null}
    </>
  );
}

/** Edits the selected node or connection; empty strings are kept so validation can name them. */
export function PropertiesPanel({ selection, onNode, onEdge }: Props) {
  const t = useT();
  return (
    <aside
      aria-label={t('bpm.designer.properties')}
      className="flex shrink-0 flex-col gap-3 border-line bg-surface p-4 max-md:border-t md:w-72 md:border-s"
    >
      <h2 className="text-sm font-semibold">{t('bpm.designer.properties')}</h2>
      {selection?.type === 'node' ? (
        <NodeFields node={selection.node} userTasks={selection.userTasks} onNode={onNode} />
      ) : null}
      {selection?.type === 'edge' ? (
        <EdgeFields edge={selection.edge} fromGateway={selection.fromGateway} onEdge={onEdge} />
      ) : null}
      {!selection ? <p className="text-sm text-muted">{t('bpm.designer.selectHint')}</p> : null}
    </aside>
  );
}
