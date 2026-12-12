/** Sample values for a simulation; a list holds customer-group keys (T-538). */
export type SampleVariables = Record<string, boolean | number | string | string[]>;

const conditionPattern = /^\$\{\s*([a-z][a-z0-9_]*)\s*(?:==\s*'([a-zA-Z0-9_-]+)'\s*)?\}$/;

export function validCondition(value: string) {
  return conditionPattern.test(value);
}

export function matchesCondition(condition: string, variables: SampleVariables) {
  const [, field, expected] = conditionPattern.exec(condition) ?? [];
  if (!field || !Object.hasOwn(variables, field)) throw new Error('MISSING_SAMPLE_VARIABLE');
  const value = variables[field];
  if (expected === undefined && typeof value === 'boolean') return value;
  if (expected !== undefined && typeof value === 'string') return value === expected;
  throw new Error('INVALID_SAMPLE_VARIABLE');
}
