// Drift check between the OpenAPI generated from the Zod route schemas and the contract
// docs/api/openapi.yaml: every implemented operation must exist there with the same x-permission
// and x-feature, and only response codes the contract lists. Contract operations not built yet are only counted.

interface Operation {
  'x-permission'?: string;
  'x-feature'?: string;
  responses?: Record<string, unknown>;
}
export type Paths = Record<string, Record<string, Operation>>;

const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch']);

export interface DiffReport {
  problems: string[];
  implemented: number;
  contracted: number;
}

export function diffOpenApi(contract: Paths, generated: Paths): DiffReport {
  const problems: string[] = [];
  let implemented = 0;
  for (const [path, operations] of Object.entries(generated)) {
    for (const [method, operation] of Object.entries(operations)) {
      if (!METHODS.has(method)) continue;
      implemented += 1;
      problems.push(
        ...compareOperation(`${method.toUpperCase()} ${path}`, contract[path]?.[method], operation),
      );
    }
  }
  const contracted = Object.values(contract)
    .flatMap((operations) => Object.keys(operations))
    .filter((method) => METHODS.has(method)).length;
  return { problems, implemented, contracted };
}

function compareOperation(
  name: string,
  expected: Operation | undefined,
  actual: Operation,
): string[] {
  if (!expected) return [`${name}: not in docs/api/openapi.yaml`];
  const problems: string[] = [];
  if (expected['x-permission'] !== actual['x-permission']) {
    const pair = `${actual['x-permission']} ≠ contract ${expected['x-permission']}`;
    problems.push(`${name}: x-permission ${pair}`);
  }
  if (expected['x-feature'] !== actual['x-feature']) {
    problems.push(`${name}: x-feature ${actual['x-feature']} ≠ contract ${expected['x-feature']}`);
  }
  const allowed = new Set(Object.keys(expected.responses ?? {}));
  for (const status of Object.keys(actual.responses ?? {})) {
    if (!allowed.has(status)) problems.push(`${name}: response ${status} not in contract`);
  }
  return problems;
}
