import { matchesCondition, type SampleVariables } from './conditions.ts';
import type { Design } from './design.ts';

/** Traces the main path, treating user tasks as completed with the supplied sample variables. */
export function simulateWorkflow(design: Design, variables: SampleVariables): string[] {
  const nodes = new Map(design.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  let node = design.nodes.find((item) => item.kind === 'start');
  while (node) {
    if (seen.has(node.id)) throw new Error('SIMULATION_CYCLE');
    seen.add(node.id);
    if (node.kind === 'end') return [...seen];
    const exits = design.edges.filter((edge) => edge.source === node?.id);
    const next =
      exits.find(
        (edge) =>
          !edge.isDefault && (!edge.condition || matchesCondition(edge.condition, variables)),
      ) ?? exits.find((edge) => edge.isDefault);
    node = next ? nodes.get(next.target) : undefined;
  }
  throw new Error('NO_SIMULATION_PATH');
}
