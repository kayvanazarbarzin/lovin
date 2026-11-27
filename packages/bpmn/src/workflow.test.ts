import { describe, expect, it } from 'vitest';
import {
  complaintReview,
  fromWorkflowXml,
  simulateWorkflow,
  supportComplaint,
  toBpmnXml,
} from './index.ts';

describe('managed workflow XML', () => {
  it('round-trips the supported designer subset and traces either branch', async () => {
    const source = { ...complaintReview, key: 'BPM-COMPLAINT-REVIEW' };
    const xml = await toBpmnXml(source);
    const imported = await fromWorkflowXml(xml, source.key);
    expect(imported.nodes.find((node) => node.id === 'review')?.candidateGroups).toEqual([
      'lavin-support',
    ]);
    expect(simulateWorkflow(imported, { approved: true })).toEqual([
      'start',
      'review',
      'decide',
      'resolved',
    ]);
    expect(simulateWorkflow(imported, { approved: false }).at(-1)).toBe('rejected');
    expect(() => simulateWorkflow(imported, {})).toThrow('MISSING_SAMPLE_VARIABLE');
    await expect(fromWorkflowXml(await toBpmnXml(imported), source.key)).resolves.toBeDefined();
  });

  it('rejects declarations and expressions outside the supported grammar', async () => {
    const xml = await toBpmnXml(complaintReview);
    await expect(
      fromWorkflowXml('<!DOCTYPE definitions>' + xml, complaintReview.key),
    ).rejects.toThrow();
    const altered = xml.replace('${approved}', '${approval.status}');
    await expect(fromWorkflowXml(altered, complaintReview.key)).rejects.toThrow();
    const dynamicLabel = xml.replace('بررسی کارشناس', '${approved}');
    await expect(fromWorkflowXml(dynamicLabel, complaintReview.key)).rejects.toThrow();
    await expect(fromWorkflowXml(xml, 'different-definition')).rejects.toThrow();
  });
});

describe('decision tasks (T-114)', () => {
  it('the complaint process keeps its DMN task and SLA variable through XML', async () => {
    const source = { ...supportComplaint, key: 'BPM-COMPLAINT-01' };
    const imported = await fromWorkflowXml(await toBpmnXml(source), source.key);
    expect(imported.nodes.find((node) => node.id === 'severity')).toMatchObject({
      kind: 'businessRuleTask',
      decisionKey: 'complaint-severity',
    });
    expect(imported.nodes.find((node) => node.id === 'sla')?.duration).toBe('${slaDuration}');
    expect(simulateWorkflow(imported, { outcome: 'resolved' })).toEqual([
      'received',
      'severity',
      'handle',
      'outcome',
      'resolved',
    ]);
  });

  it('refuses service tasks that are not plain DMN tasks', async () => {
    const xml = await toBpmnXml({ ...supportComplaint, key: 'BPM-COMPLAINT-01' });
    const expression = xml.replace(
      'flowable:type="dmn"',
      'flowable:type="dmn" flowable:class="x.Y"',
    );
    await expect(fromWorkflowXml(expression, 'BPM-COMPLAINT-01')).rejects.toThrow();
    const extraField = xml.replace(
      '</flowable:field>',
      '</flowable:field><flowable:field name="script"><flowable:string>x</flowable:string></flowable:field>',
    );
    await expect(fromWorkflowXml(extraField, 'BPM-COMPLAINT-01')).rejects.toThrow();
  });
});
