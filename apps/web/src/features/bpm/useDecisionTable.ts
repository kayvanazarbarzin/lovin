'use client';

// State of the decision-table editor (ADR-002 §6): the @lavin/bpmn table model, edited cell by
// cell; validation runs on every change, export and save go through dmn-moddle.
import { useState } from 'react';
import {
  validateDecisionTable,
  type DecisionInput,
  type DecisionOutput,
  type DecisionTable,
} from '@lavin/bpmn';

type Side = 'inputs' | 'outputs';
type Column<S extends Side> = S extends 'inputs' ? DecisionInput : DecisionOutput;

let counter = 0;
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}`;
export const definitionKey = (table: DecisionTable) =>
  'DMN-' + table.key.toUpperCase().replace(/[^A-Z0-9]+/g, '-');

function withColumn(table: DecisionTable, side: Side): DecisionTable {
  const column =
    side === 'inputs'
      ? { id: newId('input'), label: '', variable: '', type: 'string' as const }
      : { id: newId('output'), label: '', name: '', type: 'string' as const };
  const empty = side === 'inputs' ? '-' : '""';
  return {
    ...table,
    [side]: [...table[side], column],
    rules: table.rules.map((rule) => ({ ...rule, [side]: [...rule[side], empty] })),
  };
}

function withCell(
  table: DecisionTable,
  cell: { rule: number; side: Side; column: number; value: string },
) {
  return {
    ...table,
    rules: table.rules.map((rule, index) =>
      index === cell.rule
        ? {
            ...rule,
            [cell.side]: rule[cell.side].map((value, column) =>
              column === cell.column ? cell.value : value,
            ),
          }
        : rule,
    ),
  };
}

export function useDecisionTable(initial: DecisionTable) {
  const [table, setTable] = useState(initial);
  const [key, setKey] = useState(definitionKey(initial));
  const update = (change: (current: DecisionTable) => DecisionTable) => setTable(change);
  return {
    table,
    key,
    setKey,
    problems: validateDecisionTable(table),
    load: (next: DecisionTable) => {
      setTable(next);
      setKey(definitionKey(next));
    },
    patch: (change: Partial<DecisionTable>) => update((current) => ({ ...current, ...change })),
    setCell: (cell: { rule: number; side: Side; column: number; value: string }) =>
      update((current) => withCell(current, cell)),
    patchColumn: <S extends Side>(side: S, index: number, change: Partial<Column<S>>) =>
      update((current) => ({
        ...current,
        [side]: current[side].map((column, at) =>
          at === index ? { ...column, ...change } : column,
        ),
      })),
    addColumn: (side: Side) => update((current) => withColumn(current, side)),
    addRule: () =>
      update((current) => ({
        ...current,
        rules: [
          ...current.rules,
          {
            id: newId('rule'),
            inputs: current.inputs.map(() => '-'),
            outputs: current.outputs.map(() => '""'),
          },
        ],
      })),
    removeRule: (index: number) =>
      update((current) => ({ ...current, rules: current.rules.filter((_, at) => at !== index) })),
  };
}

export type DecisionTableState = ReturnType<typeof useDecisionTable>;
