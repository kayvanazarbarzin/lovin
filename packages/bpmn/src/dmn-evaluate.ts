// Dry run of a decision table (workflow simulate step): the same subset `validateDecisionTable`
// accepts, so a validated table always evaluates. FIRST returns the first matching rule; UNIQUE
// refuses more than one match. Outputs are returned typed, as Flowable stores them. A group cell
// matches when the variable (the account's group keys) holds its key.
import type { DecisionTable, InputType, ValueType } from './dmn.ts';

export interface DecisionResult {
  rule: string;
  outputs: Record<string, string | number | boolean>;
}

function literal(cell: string, type: ValueType): string | number | boolean {
  if (type === 'string') return cell.slice(1, -1);
  if (type === 'number') return Number(cell);
  return cell === 'true';
}

function matches(cell: string, value: unknown, type: InputType): boolean {
  const test = cell.trim();
  if (test === '-') return true;
  if (type === 'group') return Array.isArray(value) && value.includes(test.slice(1, -1));
  const comparison = /^(<=|>=|<|>) ?(.+)$/.exec(test);
  if (comparison && type === 'number') {
    const [, operator, bound] = comparison;
    const number = Number(value);
    const limit = Number(bound);
    if (!Number.isFinite(number)) return false;
    if (operator === '<') return number < limit;
    if (operator === '<=') return number <= limit;
    if (operator === '>') return number > limit;
    return number >= limit;
  }
  return literal(test, type) === (type === 'number' ? Number(value) : value);
}

export function evaluateDecision(
  table: DecisionTable,
  variables: Record<string, unknown>,
): DecisionResult | null {
  const hits = table.rules.filter((rule) =>
    table.inputs.every((input, index) =>
      matches(rule.inputs[index] ?? '-', variables[input.variable], input.type),
    ),
  );
  if (table.hitPolicy === 'UNIQUE' && hits.length > 1) throw new Error('DECISION_NOT_UNIQUE');
  const rule = hits[0];
  if (!rule) return null;
  const outputs = Object.fromEntries(
    table.outputs.map((output, index) => [
      output.name,
      literal((rule.outputs[index] ?? '').trim(), output.type),
    ]),
  );
  return { rule: rule.id, outputs };
}
