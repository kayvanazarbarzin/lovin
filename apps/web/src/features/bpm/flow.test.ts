import { complaintReview, validateDesign } from '@lavin/bpmn';
import { describe, expect, it } from 'vitest';
import { newId, toDesign, toFlow } from './flow.ts';

describe('designer canvas mapping', () => {
  it('round-trips a design through React Flow nodes and edges', () => {
    const { nodes, edges } = toFlow(complaintReview);
    expect(nodes).toHaveLength(complaintReview.nodes.length);
    expect(nodes.find((node) => node.id === 'start')?.type).toBe('input');
    const moved = nodes.map((node) =>
      node.id === 'review' ? { ...node, position: { x: 150.4, y: 99.6 } } : node,
    );
    const design = toDesign(complaintReview, moved, edges);
    expect(design.nodes.find((node) => node.id === 'review')).toMatchObject({
      x: 150,
      y: 100,
      candidateGroups: ['lavin-support'],
    });
    expect(design.edges).toEqual(complaintReview.edges);
    expect(validateDesign(design)).toEqual([]);
  });

  it('new ids are unique XML names', () => {
    const ids = Array.from({ length: 50 }, () => newId('userTask'));
    expect(new Set(ids).size).toBe(50);
    expect(ids.every((id) => /^[A-Za-z_][\w.-]*$/.test(id))).toBe(true);
  });
});
