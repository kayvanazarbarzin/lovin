import { BpmnModdle } from 'bpmn-moddle';
import { describe, expect, it } from 'vitest';
import { complaintReview, toBpmnXml, validateDesign, type Design } from './index.ts';

describe('BPMN designer model', () => {
  it('accepts the sample and names every problem of a broken design', () => {
    expect(validateDesign(complaintReview)).toEqual([]);
    const broken: Design = {
      key: '1bad key',
      name: 'x',
      nodes: [
        { id: 'a', kind: 'userTask', name: 'A', x: 0, y: 0 },
        { id: 'g', kind: 'exclusiveGateway', name: 'G', x: 0, y: 0 },
        { id: 't', kind: 'timerBoundary', name: 'T', x: 0, y: 0, attachedTo: 'g', duration: '4h' },
        {
          id: 'd',
          kind: 'timerBoundary',
          name: 'D',
          x: 0,
          y: 0,
          attachedTo: 'a',
          dueDate: '2026-01-01T00:00:00Z',
        },
      ],
      edges: [{ id: 'e', source: 'a', target: 'zz' }],
    };
    expect(validateDesign(broken)).toEqual(
      expect.arrayContaining([
        'process key is not a valid XML name',
        'exactly one start event',
        'at least one end event',
        'e: connects unknown nodes',
        't: timer must be attached to a user task',
        't: duration must be ISO-8601 (PT4H) or a variable (${slaDuration})',
        'd: a due date is a variable (${slaDueAt}) and replaces the duration',
      ]),
    );
  });

  it('exports BPMN 2.0 XML with DI that parses back without warnings', async () => {
    const xml = await toBpmnXml(complaintReview);
    expect(xml).toContain('xmlns:flowable="http://flowable.org/bpmn"');
    expect(xml).toContain('flowable:candidateGroups="lavin-support"');
    expect(xml).toContain(
      '<bpmn:timeDuration xsi:type="bpmn:tFormalExpression">PT4H</bpmn:timeDuration>',
    );
    expect(xml).toContain('default="f_rejected"');
    const parsed = await new BpmnModdle().fromXML(xml);
    expect(parsed.warnings).toEqual([]);
    const definitions = parsed.rootElement as unknown as {
      rootElements: { flowElements: unknown[] }[];
      diagrams: { plane: { planeElement: unknown[] } }[];
    };
    expect(definitions.rootElements[0]?.flowElements).toHaveLength(14);
    expect(definitions.diagrams[0]?.plane.planeElement).toHaveLength(14);
  });

  it('refuses to export an invalid design', async () => {
    await expect(
      toBpmnXml({ ...complaintReview, nodes: complaintReview.nodes.slice(1) }),
    ).rejects.toThrow(/exactly one start/);
  });
});

describe('slice processes', () => {
  it('support complaint and content approval are valid and export', async () => {
    const { contentApproval, supportComplaint } = await import('./index.ts');
    for (const design of [supportComplaint, contentApproval]) {
      expect(validateDesign(design)).toEqual([]);
      expect(await toBpmnXml(design)).toContain(`id="${design.key}"`);
    }
  });
});
