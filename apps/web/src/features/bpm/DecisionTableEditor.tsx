'use client';

// Decision-table editor (ADR-002 §6, DMN 1.3 via dmn-moddle). Cells are short FEEL unary tests
// (`-`, `"critical"`, `>= 70`) and literals, kept left-to-right; the rest of the page follows RTL.
// A customer-group column (T-538) reads `customerGroups`; its cells pick one of the tenant's groups.
// Save, validate, simulate and the deployment request go through the same API cycle as BPMN.
import {
  complaintSeverity,
  discountApproval,
  GROUP_VARIABLE,
  leadRouting,
  toDmnXml,
  type DecisionTable,
  type ValueType,
} from '@lavin/bpmn';
import { Button, DataTable, Input, Select } from '@lavin/ui';
import { useDecisionTable, type DecisionTableState } from './useDecisionTable.ts';
import { WorkflowActions } from './WorkflowActions.tsx';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';

const SAMPLES: Record<string, () => DecisionTable> = {
  'complaint-severity': () => complaintSeverity(),
  'lead-routing': () => leadRouting,
  'discount-approval': () => discountApproval,
};
const TYPES = ['string', 'number', 'boolean'].map((value) => ({ value, label: value }));
const CELL = 'w-full rounded-control border border-line bg-surface px-2 py-1 text-sm';
/** The tenant's customer groups; `null` when the user may not list them (cells take `"key"`). */
export type Groups = { value: string; label: string }[] | null;
type Props = { state: DecisionTableState; groups: Groups };

const samplesOf = (table: DecisionTable) =>
  JSON.stringify(
    Object.fromEntries(
      table.inputs.map((input) => [
        input.variable,
        input.type === 'number'
          ? 0
          : input.type === 'boolean'
            ? false
            : input.type === 'group'
              ? []
              : '',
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
      <Button size="sm" variant="secondary" onClick={() => state.addColumn('inputs')}>
        {t('bpm.decisions.addInput')}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => state.addColumn('outputs')}>
        {t('bpm.decisions.addOutput')}
      </Button>
      <Button size="sm" variant="secondary" onClick={state.addRule}>
        {t('bpm.decisions.addRule')}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={state.problems.length > 0}
        onClick={() => download(state.table)}
      >
        {t('bpm.decisions.download')}
      </Button>
    </div>
  );
}

type ColumnProps = { state: DecisionTableState; side: 'inputs' | 'outputs'; index: number };

/** Inputs may also be a customer-group column, which always reads `customerGroups`. */
function TypeSelect({ state, side, index }: ColumnProps) {
  const t = useT();
  const column = state.table[side][index];
  const types =
    side === 'inputs' ? [...TYPES, { value: 'group', label: t('bpm.decisions.groupType') }] : TYPES;
  const change = (value: string) =>
    value === 'group'
      ? state.patchColumn('inputs', index, { type: 'group', variable: GROUP_VARIABLE })
      : state.patchColumn(side, index, { type: value as ValueType });
  return (
    <Select
      label={t('bpm.decisions.type')}
      options={types}
      value={column?.type ?? 'string'}
      dir="ltr"
      onValueChange={change}
    />
  );
}

function ColumnHeader({ state, side, index }: ColumnProps) {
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
        readOnly={column.type === 'group'}
        onChange={(event) => rename(event.target.value)}
      />
      <TypeSelect state={state} side={side} index={index} />
    </th>
  );
}

type CellProps = Props & {
  rule: number;
  side: 'inputs' | 'outputs';
  column: number;
  value: string;
};

/** One of the tenant's groups as the FEEL string `"key"`, or `-` for any customer. */
function GroupCell({ label, value, groups, onChange }: GroupCellProps) {
  const t = useT();
  const options = [
    { value: '-', label: t('bpm.decisions.anyGroup') },
    ...groups.map((group) => ({ value: JSON.stringify(group.value), label: group.label })),
  ];
  if (!options.some((option) => option.value === value)) options.push({ value, label: value });
  return (
    <select
      className={CELL}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
type GroupCellProps = {
  label: string;
  value: string;
  groups: NonNullable<Groups>;
  onChange: (value: string) => void;
};

function Cell({ state, groups, rule, side, column, value }: CellProps) {
  const t = useT();
  const header = state.table[side][column];
  const label = `${t('bpm.decisions.rule')} ${rule + 1} — ${header?.label ?? ''}`;
  const set = (next: string) => state.setCell({ rule, side, column, value: next });
  if (header?.type === 'group' && groups)
    return <GroupCell label={label} value={value} groups={groups} onChange={set} />;
  return (
    <input
      dir="ltr"
      autoComplete="off"
      spellCheck={false}
      className={`${CELL} font-mono`}
      aria-label={label}
      value={value}
      onChange={(event) => set(event.target.value)}
    />
  );
}

function Rules({ state, groups }: Props) {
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
                <Cell {...{ state, groups, side, column, value }} rule={ruleIndex} />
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

function Grid({ state, groups }: Props) {
  const t = useT();
  const { table } = state;
  return (
    <DataTable>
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
          <th scope="col" className="p-1">
            <span className="sr-only">{t('bpm.decisions.ruleActions')}</span>
          </th>
        </tr>
      </thead>
      <Rules state={state} groups={groups} />
    </DataTable>
  );
}

export function DecisionTableEditor({ canSubmit, groups }: { canSubmit: boolean; groups: Groups }) {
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
          design: table,
          samples: samplesOf(table),
        }}
        setKey={state.setKey}
        canSubmit={canSubmit}
        hasProblems={state.problems.length > 0}
      />
      <Grid state={state} groups={groups} />
      <p className="text-sm text-muted">{t('bpm.decisions.cellHint')}</p>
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
