import { discountApproval, GROUP_VARIABLE, type DecisionTable } from '@lavin/bpmn';
import { toLatinDigits } from '@lavin/i18n';

export const discountKey = 'DMN-DISCOUNT-APPROVAL';
/** One row: up to `limit` % (empty: any discount) for customers in `group` (empty: everyone). */
export type Band = { group: string; limit: string; route: string };
export const routes = ['none', 'sales_manager'] as const;
const GROUP_KEY = /^[a-z0-9_]{1,40}$/;

/** The discount table, with or without the customer-group column (T-538). */
function supported(table: DecisionTable) {
  const [discount, group, ...extra] = table.inputs;
  const [output, ...more] = table.outputs;
  return (
    table.key === discountApproval.key &&
    table.hitPolicy === 'FIRST' &&
    discount?.variable === 'discountPercent' &&
    discount.type === 'number' &&
    (!group || (group.variable === GROUP_VARIABLE && group.type === 'group')) &&
    !extra.length &&
    output?.name === 'approver' &&
    output.type === 'string' &&
    !more.length
  );
}

function bandOf(rule: DecisionTable['rules'][number], width: number): Band | null {
  const [condition = '', groupCell = '-'] = rule.inputs;
  const limit = condition === '-' ? '' : /^<=\s*([0-9]+(?:\.[0-9]+)?)$/.exec(condition)?.[1];
  const group = groupCell === '-' ? '' : /^"([a-z0-9_]{1,40})"$/.exec(groupCell)?.[1];
  const route = /^"(none|sales_manager|director)"$/.exec(rule.outputs[0] ?? '')?.[1];
  if (limit === undefined || group === undefined || !route) return null;
  if (rule.inputs.length !== width || rule.outputs.length !== 1) return null;
  return { group, limit, route: route === 'director' ? '' : route };
}

export function readBands(table: DecisionTable): Band[] | null {
  if (!supported(table)) return null;
  const bands = table.rules.map((rule) => bandOf(rule, table.inputs.length));
  const last = bands.at(-1);
  if (!last || last.group || last.limit || bands.some((band) => !band)) return null;
  return bands as Band[];
}

export function discountPercent(text: string) {
  const value = toLatinDigits(text.trim()).replace('٫', '.');
  if (!/^\d+(?:\.\d{1,6})?$/.test(value) || Number(value) > 100) return null;
  return Number(value);
}

const validBand = (band: Band) =>
  !!band &&
  typeof band.limit === 'string' &&
  typeof band.group === 'string' &&
  (band.group === '' || GROUP_KEY.test(band.group)) &&
  routes.some((route) => route === band.route);

/** The band's limit above `floor` (its group's previous limit); a group row may take any discount. */
function bandLimit(band: Band, floor: number) {
  if (floor === Infinity) return null;
  if (band.limit === '') return band.group ? Infinity : null;
  const limit = discountPercent(band.limit);
  return limit !== null && limit > floor && limit < 100 ? limit : null;
}

/**
 * Group rows first (FIRST would hide a group row behind an everyone row), limits rising within a
 * group, and a final row for every other discount.
 */
export function policyTable(bands: Band[]): DecisionTable | null {
  if (!Array.isArray(bands) || !bands.length || bands.length > 200) return null;
  const floors = new Map<string, number>();
  let everyone = false;
  const rules = [];
  for (const [index, band] of bands.entries()) {
    const last = index === bands.length - 1;
    if (!validBand(band) || (band.group && (everyone || last))) return null;
    everyone ||= !band.group;
    const floor = floors.get(band.group) ?? -1;
    const limit = last ? (band.limit === '' ? Infinity : null) : bandLimit(band, floor);
    if (limit === null) return null;
    floors.set(band.group, limit);
    const condition = limit === Infinity ? '-' : '<= ' + limit;
    const group = band.group ? JSON.stringify(band.group) : '-';
    rules.push({
      id: 'band_' + index,
      inputs: [condition, group],
      outputs: [JSON.stringify(band.route)],
    });
  }
  return { ...discountApproval, rules };
}
