import { describe, expect, it } from 'vitest';
import { complaintReview, fromWorkflowXml, simulateWorkflow, toBpmnXml } from './index.ts';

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
