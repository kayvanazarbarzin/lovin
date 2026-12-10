import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workflowFiles } from './export.ts';
import {
  aiChangeRelease,
  campaignApproval,
  contentApproval,
  fromWorkflowXml,
  leadToMeeting,
  quoteApproval,
  simulateWorkflow,
  supportComplaint,
  toBpmnXml,
  validateDesign,
  type Design,
  type SampleVariables,
} from './index.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const endOf = async (design: Design, variables: SampleVariables) =>
  simulateWorkflow(await fromWorkflowXml(await toBpmnXml(design), design.key), variables).at(-1);

describe('P0 processes (T-118)', () => {
  it('are valid designs that survive the XML round trip', async () => {
    for (const design of [
      leadToMeeting,
      quoteApproval,
      aiChangeRelease,
      supportComplaint,
      contentApproval,
      campaignApproval,
    ]) {
      expect(validateDesign(design)).toEqual([]);
      expect((await fromWorkflowXml(await toBpmnXml(design), design.key)).nodes).toHaveLength(
        design.nodes.length,
      );
    }
  });

  it('each has a happy path and a rejection path', async () => {
    expect(await endOf(leadToMeeting, { qualified: true })).toBe('qualified');
    expect(await endOf(leadToMeeting, { qualified: false })).toBe('disqualified');
    expect(await endOf(quoteApproval, { approver: 'none', accepted: true })).toBe('accepted');
    expect(await endOf(quoteApproval, { approver: 'director', approved: false })).toBe('rejected');
    // a failed gate ends before any approval; an approved change needs several card outcomes
    expect(await endOf(aiChangeRelease, { eval_passed: false })).toBe('failed');
    expect(await endOf(aiChangeRelease, { eval_passed: true, outcome: 'rejected' })).toBe(
      'rejected',
    );
    expect(await endOf(supportComplaint, { outcome: 'resolved', confirmed: true })).toBe('closed');
    expect(await endOf(supportComplaint, { outcome: 'rejected' })).toBe('rejected');
    // Each content step has its own outcome, so one sample cannot walk the whole path; dropping the
    // first card straight on "published" finds no way out of review (AT-06).
    await expect(endOf(contentApproval, { outcome: 'published' })).rejects.toThrow(
      'NO_SIMULATION_PATH',
    );
    await expect(endOf(campaignApproval, { outcome: 'approved' })).rejects.toThrow(
      'NO_SIMULATION_PATH',
    );
  });

  it('service tasks are external-worker topics; files in workflows/ match the models', async () => {
    const xml = await toBpmnXml(leadToMeeting);
    expect(xml).toContain('flowable:type="external-worker" flowable:topic="lead.assign"');
    const campaign = await toBpmnXml(campaignApproval);
    for (const topic of ['campaign.start', 'campaign.finish'])
      expect(campaign).toContain(`flowable:type="external-worker" flowable:topic="${topic}"`);
    expect(campaign).toContain('${startsAt}');
    expect(campaign).toContain('${endsAt}');
    const release = await toBpmnXml(aiChangeRelease);
    for (const topic of ['evaluate', 'stage', 'check', 'rollback'])
      expect(release).toContain(
        `flowable:type="external-worker" flowable:topic="ai.release.${topic}"`,
      );
    expect(release).toContain('${monitorUntil}');
    for (const [path, content] of await workflowFiles())
      expect(
        await readFile(resolve(ROOT, path), 'utf8'),
        `${path} is stale: pnpm workflows:export`,
      ).toBe(content);
  });
});
