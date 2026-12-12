// Decision tables (ADR-002 §6): Lavin's table editor model ⇄ DMN 1.3 XML through dmn-moddle (MIT).
// Only the subset the editor shows and Flowable runs: one decision with one table, hit policy FIRST
// or UNIQUE, inputs read one process variable each, cells are simple unary tests ('-', a literal,
// or a comparison with a number), outputs are literals. Anything else is refused. A customer-group
// column (T-538) reads `customerGroups`, the account's current group keys; its cell names one group
// and runs in Flowable as a collection test.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- script .d.ts for an untyped module
/// <reference path="./dmn-moddle.d.ts" />
import { DmnModdle } from 'dmn-moddle';

export type HitPolicy = 'FIRST' | 'UNIQUE';
export type ValueType = 'string' | 'number' | 'boolean';
/** Input columns also take `group`: the cell is `-` or a group key, e.g. `"vip"`. */
export type InputType = ValueType | 'group';
/** The process variable a group column reads: the account's current group keys (a list). */
export const GROUP_VARIABLE = 'customerGroups';

export interface DecisionInput {
  id: string;
  label: string;
  /** The process variable the column reads (`customerGroups` for a group column). */
  variable: string;
  type: InputType;
}

export interface DecisionOutput {
  id: string;
  label: string;
  /** The process variable the result is stored in. */
  name: string;
  type: ValueType;
}

export interface DecisionRule {
  id: string;
  /** One unary test per input: `-`, `"text"`, `12`, `true`, `>= 70`. */
  inputs: string[];
  /** One literal per output: `"PT4H"`, `5`, `false`. */
  outputs: string[];
}

export interface DecisionTable {
  /** Decision key that BPMN tasks reference, e.g. `complaint-severity`. */
  key: string;
  name: string;
  hitPolicy: HitPolicy;
  inputs: DecisionInput[];
  outputs: DecisionOutput[];
  rules: DecisionRule[];
}

const KEY = /^[A-Za-z_][\w-]{0,63}$/;
const VARIABLE = /^[A-Za-z_]\w{0,63}$/;
const LITERAL: Record<InputType, RegExp> = {
  string: /^"[^"\\\n]{0,200}"$/,
  number: /^-?\d{1,15}(\.\d{1,6})?$/,
  boolean: /^(true|false)$/,
  group: /^"[a-z0-9_]{1,40}"$/,
};
const OUTPUT_TYPES: readonly string[] = ['string', 'number', 'boolean'];
const COMPARISON = /^(<|<=|>|>=) ?-?\d{1,15}(\.\d{1,6})?$/;

const validInput = (cell: string, type: InputType) =>
  cell === '-' || LITERAL[type].test(cell) || (type === 'number' && COMPARISON.test(cell));

function shapeErrors(table: DecisionTable): string[] {
  const errors: string[] = [];
  if (!KEY.test(table.key)) errors.push('decision key is not a valid name');
  if (!table.name.trim() || table.name.length > 200) errors.push('name is required (≤ 200)');
  if (!['FIRST', 'UNIQUE'].includes(table.hitPolicy))
    errors.push('hit policy must be FIRST or UNIQUE');
  if (table.inputs.length < 1 || table.inputs.length > 10) errors.push('1 to 10 inputs');
  if (table.outputs.length < 1 || table.outputs.length > 10) errors.push('1 to 10 outputs');
  if (table.rules.length < 1 || table.rules.length > 200) errors.push('1 to 200 rules');
  const ids = [table.inputs, table.outputs, table.rules].flat().map((item) => item.id);
  if (ids.some((id) => !KEY.test(id)) || new Set(ids).size !== ids.length)
    errors.push('ids must be unique valid names');
  if (table.inputs.some((input) => !VARIABLE.test(input.variable)))
    errors.push('every input reads one variable');
  if (
    table.inputs.some((input) => (input.type === 'group') !== (input.variable === GROUP_VARIABLE))
  )
    errors.push(`a group column, and only it, reads ${GROUP_VARIABLE}`);
  if (table.outputs.some((output) => !OUTPUT_TYPES.includes(output.type)))
    errors.push('outputs are text, numbers or yes/no');
  const names = table.outputs.map((output) => output.name);
  if (names.some((name) => !VARIABLE.test(name)) || new Set(names).size !== names.length)
    errors.push('output names must be unique variable names');
  return errors;
}

function ruleErrors(table: DecisionTable, rule: DecisionRule): string[] {
  const errors: string[] = [];
  if (rule.inputs.length !== table.inputs.length || rule.outputs.length !== table.outputs.length)
    return [`${rule.id}: one cell per column`];
  rule.inputs.forEach((cell, index) => {
    const input = table.inputs[index];
    if (input && !validInput(cell.trim(), input.type))
      errors.push(`${rule.id}: input ${input.label}`);
  });
  rule.outputs.forEach((cell, index) => {
    const output = table.outputs[index];
    if (output && !LITERAL[output.type].test(cell.trim()))
      errors.push(`${rule.id}: output ${output.label}`);
  });
  return errors;
}

/** Problems that would make the table undeployable or ambiguous; empty when valid. */
export function validateDecisionTable(table: DecisionTable): string[] {
  const errors = shapeErrors(table);
  if (errors.length) return errors;
  for (const rule of table.rules) errors.push(...ruleErrors(table, rule));
  if (table.hitPolicy === 'UNIQUE') {
    const seen = new Set<string>();
    for (const rule of table.rules) {
      const inputs = rule.inputs.map((cell) => cell.trim()).join('|');
      if (seen.has(inputs)) errors.push(`${rule.id}: same inputs as another rule (UNIQUE)`);
      seen.add(inputs);
    }
  }
  return errors;
}

/** The group keys a table's group columns name (to check they exist before it is published). */
export function decisionGroups(table: DecisionTable): string[] {
  const keys = table.inputs.flatMap((input, index) =>
    input.type === 'group' ? table.rules.map((rule) => rule.inputs[index]?.trim() ?? '-') : [],
  );
  return [...new Set(keys.filter((cell) => cell !== '-').map((cell) => cell.slice(1, -1)))];
}

/** A group cell as Flowable runs it: does the account's group list hold the key. */
const groupEntry = (cell: string) =>
  cell === '-' ? cell : `\${collection:contains(${GROUP_VARIABLE}, ${cell})}`;

const DMN_NAMESPACE = 'https://lavin.local/dmn';

type Moddle = ReturnType<typeof DmnModdle>;

function decisionTable(moddle: Moddle, table: DecisionTable) {
  const text = (id: string, value: string, type = 'dmn:LiteralExpression') =>
    moddle.create(type, { id, text: value });
  return moddle.create('dmn:DecisionTable', {
    id: `${table.key}_table`,
    hitPolicy: table.hitPolicy,
    input: table.inputs.map((input) =>
      moddle.create('dmn:InputClause', {
        id: input.id,
        label: input.label,
        inputExpression: moddle.create('dmn:LiteralExpression', {
          id: `${input.id}_expression`,
          typeRef: input.type === 'group' ? 'string' : input.type,
          text: input.variable,
        }),
      }),
    ),
    output: table.outputs.map(({ id, label, name, type }) =>
      moddle.create('dmn:OutputClause', { id, label, name, typeRef: type }),
    ),
    rule: table.rules.map((rule) =>
      moddle.create('dmn:DecisionRule', {
        id: rule.id,
        inputEntry: rule.inputs.map((cell, index) => {
          const group = table.inputs[index]?.type === 'group';
          const entry = group ? groupEntry(cell.trim()) : cell.trim();
          return text(`${rule.id}_in${index}`, entry, 'dmn:UnaryTests');
        }),
        outputEntry: rule.outputs.map((cell, index) => text(`${rule.id}_out${index}`, cell.trim())),
      }),
    ),
  });
}

export async function toDmnXml(table: DecisionTable): Promise<string> {
  const errors = validateDecisionTable(table);
  if (errors.length) throw new Error('invalid decision table: ' + errors.join('; '));
  const moddle = DmnModdle();
  const decision = moddle.create('dmn:Decision', {
    id: table.key,
    name: table.name,
    decisionLogic: decisionTable(moddle, table),
  });
  const definitions = moddle.create('dmn:Definitions', {
    id: `${table.key}_definitions`,
    name: table.name,
    namespace: DMN_NAMESPACE,
    drgElement: [decision],
  });
  return (await moddle.toXML(definitions, { format: true })).xml;
}
