'use client';

// Decision-table editor (ADR-002 §6, DMN 1.3 via dmn-moddle). Cells are short FEEL unary tests
// (`-`, `"critical"`, `>= 70`) and literals, kept left-to-right; the rest of the page follows RTL.
// Save, validate, simulate and the deployment request go through the same API cycle as BPMN.
import {
  complaintSeverity,
  discountApproval,
  leadRouting,
  toDmnXml,
  type DecisionTable,
  type ValueType,
} from '@lavin/bpmn';
import { Button, Input, Select } from '@lavin/ui';
import { useDecisionTable, type DecisionTableState } from './useDecisionTable.ts';
import { WorkflowActions } from './WorkflowActions.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const SAMPLES: Record<string, () => DecisionTable> = {
  'complaint-severity': () => complaintSeverity(),
  'lead-routing': () => leadRouting,
  'discount-approval': () => discountApproval,
};
const TYPES = ['string', 'number', 'boolean'].map((value) => ({ value, label: value }));
const CELL = 'w-full rounded-control border border-line bg-surface px-2 py-1 font-mono text-sm';

const samplesOf = (table: DecisionTable) =>
  JSON.stringify(
    Object.fromEntries(
      table.inputs.map((input) => [
        input.variable,
        input.type === 'number' ? 0 : input.type === 'boolean' ? false : '',
      ]),
    ),
  );

function download(table: DecisionTable) {
  void toDmnXml(table).then((xml) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([xml], { type: 'text/xml' }));
    link.download = `${table.key}.dmn`;
    link.click();
  });
}

const POLICIES = [
  { value: 'FIRST', label: 'bpm.decisions.first' },
  { value: 'UNIQUE', label: 'bpm.decisions.unique' },
] as const;

function Settings({ state }: { state: DecisionTableState }) {
  const t = useT();
  const locale = useLocale();
  const options = Object.keys(SAMPLES).map((value) => ({ value, label: value }));
  return (
    <>
      <Select
        locale={locale}
        label={t('bpm.decisions.sample')}
        options={options}
        value={state.table.key}
        onValueChange={(value) => state.load(SAMPLES[value]?.() ?? state.table)}
      />
      <Input
        label={t('bpm.decisions.name')}
        value={state.table.name}
        onChange={(event) => state.patch({ name: event.target.value })}
      />
      <Select
        locale={locale}
        label={t('bpm.decisions.hitPolicy')}
        options={POLICIES.map((policy) => ({ value: policy.value, label: t(policy.label) }))}
        value={state.table.hitPolicy}
        onValueChange={(value) =>
          state.patch({ hitPolicy: value === 'UNIQUE' ? 'UNIQUE' : 'FIRST' })
        }
      />
    </>
  );
}

function Toolbar({ state }: { state: DecisionTableState }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Settings state={state} />
      <Button size="sm" onClick={() => state.addColumn('inputs')}>
        {t('bpm.decisions.addInput')}
      </Button>
      <Button size="sm" onClick={() => state.addColumn('outputs')}>
        {t('bpm.decisions.addOutput')}
      </Button>
      <Button size="sm" onClick={state.addRule}>
        {t('bpm.decisions.addRule')}
      </Button>
      <Button size="sm" disabled={state.problems.length > 0} onClick={() => download(state.table)}>
        {t('bpm.decisions.download')}
      </Button>
    </div>
  );
}

function ColumnHeader({
  state,
  side,
  index,
}: {
  state: DecisionTableState;
  side: 'inputs' | 'outputs';
  index: number;
}) {
  const t = useT();
  const column = state.table[side][index];
  if (!column) return null;
  const variable = 'variable' in column ? column.variable : column.name;
  const rename = (value: string) =>
    side === 'inputs'
      ? state.patchColumn('inputs', index, { variable: value })
      : state.patchColumn('outputs', index, { name: value });
  return (
    <th scope="col" className="min-w-40 p-1 align-top">
      <Input
        label={t(side === 'inputs' ? 'bpm.decisions.input' : 'bpm.decisions.output')}
        value={column.label}
        onChange={(event) => state.patchColumn(side, index, { label: event.target.value })}
      />
      <Input
        label={t('bpm.decisions.variable')}
        value={variable}
        dir="ltr"
        onChange={(event) => rename(event.target.value)}
      />
      <Select
        label={t('bpm.decisions.type')}
        options={TYPES}
        value={column.type}
        dir="ltr"
        onValueChange={(value) => state.patchColumn(side, index, { type: value as ValueType })}
      />
    </th>
  );
}

function Rules({ state }: { state: DecisionTableState }) {
  const t = useT();
  const { table } = state;
  return (
    <tbody>
      {table.rules.map((rule, ruleIndex) => (
        <tr key={rule.id} className="border-t border-line">
          <th scope="row" className="p-1 text-sm">
            {ruleIndex + 1}
          </th>
          {(['inputs', 'outputs'] as const).flatMap((side) =>
            rule[side].map((value, column) => (
              <td key={`${side}-${table[side][column]?.id ?? column}`} className="p-1">
                <input
                  dir="ltr"
                  className={CELL}
                  aria-label={`${t('bpm.decisions.rule')} ${ruleIndex + 1} — ${table[side][column]?.label ?? ''}`}
                  value={value}
                  onChange={(event) =>
                    state.setCell({ rule: ruleIndex, side, column, value: event.target.value })
                  }
                />
              </td>
            )),
          )}
          <td className="p-1">
            <Button size="sm" variant="ghost" onClick={() => state.removeRule(ruleIndex)}>
              {t('bpm.decisions.removeRule')}
            </Button>
          </td>
        </tr>
      ))}
    </tbody>
  );
}

function Grid({ state }: { state: DecisionTableState }) {
  const { table } = state;
  return (
    <div className="overflow-x-auto rounded-control border border-line">
      <table className="w-full text-start">
        <caption className="sr-only">{table.name}</caption>
        <thead>
          <tr>
            <th scope="col" className="p-1">
              #
            </th>
            {table.inputs.map((input, index) => (
              <ColumnHeader key={input.id} state={state} side="inputs" index={index} />
            ))}
            {table.outputs.map((output, index) => (
              <ColumnHeader key={output.id} state={state} side="outputs" index={index} />
            ))}
            <th scope="col" className="p-1" />
          </tr>
        </thead>
        <Rules state={state} />
      </table>
    </div>
  );
}

export function DecisionTableEditor({ canSubmit }: { canSubmit: boolean }) {
  const t = useT();
  const state = useDecisionTable(complaintSeverity());
  const { table } = state;
  return (
    <div className="flex flex-col gap-3">
      <Toolbar state={state} />
      <WorkflowActions
        source={{
          key: state.key,
          kind: 'dmn',
          xml: () => toDmnXml(table),
          samples: samplesOf(table),
        }}
        setKey={state.setKey}
        canSubmit={canSubmit}
        hasProblems={state.problems.length > 0}
      />
      <Grid state={state} />
      <p className="text-sm text-ink-muted">{t('bpm.decisions.cellHint')}</p>
      {state.problems.length ? (
        <ul role="alert" className="list-disc ps-6 text-sm text-danger-600">
          {state.problems.map((problem) => (
            <li key={problem} dir="auto">
              {problem}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
