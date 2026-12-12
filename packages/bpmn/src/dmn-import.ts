// DMN XML (uploaded or edited elsewhere) → Lavin's table model. Anything outside the supported
// subset throws `UNSUPPORTED_DMN`; callers then run `validateDecisionTable` on the result. A column
// reading `customerGroups` is a group column; its collection tests read back as group keys.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- script .d.ts for an untyped module
/// <reference path="./dmn-moddle.d.ts" />
import { DmnModdle } from 'dmn-moddle';
import { GROUP_VARIABLE, type DecisionTable, type HitPolicy, type ValueType } from './dmn.ts';

type Element = Record<string, unknown>;
const object = (value: unknown): Element =>
  typeof value === 'object' && value !== null ? (value as Element) : {};
const elements = (value: unknown): Element[] => (Array.isArray(value) ? value.map(object) : []);
const string = (value: unknown) => (typeof value === 'string' ? value : '');
const TYPES: readonly string[] = ['string', 'number', 'boolean'];

function supported(condition: boolean): asserts condition {
  if (!condition) throw new Error('UNSUPPORTED_DMN');
}

function valueType(value: unknown): ValueType {
  supported(TYPES.includes(string(value)));
  return string(value) as ValueType;
}

const GROUP_ENTRY = /^\$\{collection:contains\(customerGroups, ("[a-z0-9_]{1,40}")\)\}$/u;

/** A group column's cell: `-`, or the key its collection test names. */
function groupCell(text: string) {
  const cell = text.trim();
  if (cell === '-') return cell;
  const key = GROUP_ENTRY.exec(cell)?.[1];
  supported(key !== undefined);
  return key;
}

function readInputs(table: Element) {
  return elements(table['input']).map((input) => {
    const expression = object(input['inputExpression']);
    const variable = string(expression['text']).trim();
    const type = valueType(expression['typeRef']);
    return {
      id: string(input['id']),
      label: string(input['label']),
      variable,
      type: variable === GROUP_VARIABLE ? ('group' as const) : type,
    };
  });
}

function readTable(decision: Element): DecisionTable {
  const table = object(decision['decisionLogic']);
  supported(table['$type'] === 'dmn:DecisionTable');
  const hitPolicy = string(table['hitPolicy']) || 'UNIQUE';
  supported(hitPolicy === 'FIRST' || hitPolicy === 'UNIQUE');
  const inputs = readInputs(table);
  return {
    key: string(decision['id']),
    name: string(decision['name']),
    hitPolicy: hitPolicy as HitPolicy,
    inputs,
    outputs: elements(table['output']).map((output) => ({
      id: string(output['id']),
      label: string(output['label']),
      name: string(output['name']),
      type: valueType(output['typeRef']),
    })),
    rules: elements(table['rule']).map((rule) => ({
      id: string(rule['id']),
      inputs: elements(rule['inputEntry']).map((entry, index) =>
        inputs[index]?.type === 'group' ? groupCell(string(entry['text'])) : string(entry['text']),
      ),
      outputs: elements(rule['outputEntry']).map((entry) => string(entry['text'])),
    })),
  };
}

export async function fromDmnXml(xml: string): Promise<DecisionTable> {
  supported(xml.length <= 2_000_000 && !/<!DOCTYPE|<!ENTITY/i.test(xml));
  const parsed = await DmnModdle()
    .fromXML(xml, 'dmn:Definitions')
    .catch(() => null);
  supported(parsed !== null && parsed.warnings.length === 0);
  const decisions = elements(object(parsed.rootElement)['drgElement']);
  supported(decisions.length === 1 && decisions[0]?.['$type'] === 'dmn:Decision');
  return readTable(decisions[0] ?? {});
}
