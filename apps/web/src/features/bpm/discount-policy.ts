import { discountApproval, type DecisionTable } from '@lavin/bpmn';
import { toLatinDigits } from '@lavin/i18n';

export const discountKey = 'DMN-DISCOUNT-APPROVAL';
export type Band = { limit: string; route: string };
export const routes = ['none', 'sales_manager'] as const;

export function readBands(table: DecisionTable): Band[] | null {
  if (
    table.key !== discountApproval.key ||
    table.hitPolicy !== 'FIRST' ||
    table.inputs.length !== 1 ||
    table.inputs[0]?.variable !== 'discountPercent' ||
    table.outputs.length !== 1 ||
    table.outputs[0]?.name !== 'approver' ||
    table.inputs[0].type !== 'number' ||
    table.outputs[0].type !== 'string'
  )
    return null;
  const bands: Band[] = [];
  for (const [index, rule] of table.rules.entries()) {
    const condition = rule.inputs[0] ?? '';
    const limit = /^<=\s*([0-9]+(?:\.[0-9]+)?)$/.exec(condition)?.[1];
    const route = /^"(none|sales_manager|director)"$/.exec(rule.outputs[0] ?? '')?.[1];
    const last = index === table.rules.length - 1;
    if (
      !route ||
      (last ? condition !== '-' : !limit) ||
      rule.inputs.length !== 1 ||
      rule.outputs.length !== 1
    )
      return null;
    bands.push({ limit: limit ?? '', route: route === 'director' ? '' : route });
  }
  return bands.length ? bands : null;
}

export function discountPercent(text: string) {
  const value = toLatinDigits(text.trim()).replace('٫', '.');
  if (!/^\d+(?:\.\d{1,6})?$/.test(value) || Number(value) > 100) return null;
  return Number(value);
}

export function policyTable(bands: Band[]): DecisionTable | null {
  if (!Array.isArray(bands) || !bands.length || bands.length > 200) return null;
  const rules = [];
  let previous = -1;
  for (const [index, band] of bands.entries()) {
    const last = index === bands.length - 1;
    if (!band || typeof band.limit !== 'string') return null;
    const limit = discountPercent(band.limit);
    if (!routes.some((route) => route === band.route)) return null;
    if (last ? band.limit !== '' : limit === null || limit <= previous || limit >= 100) return null;
    previous = limit ?? previous;
    rules.push({
      id: 'band_' + index,
      inputs: [last ? '-' : '<= ' + limit],
      outputs: [JSON.stringify(band.route)],
    });
  }
  return { ...discountApproval, rules };
}
