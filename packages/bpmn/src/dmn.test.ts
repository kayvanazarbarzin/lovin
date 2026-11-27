import { describe, expect, it } from 'vitest';
import {
  complaintSeverity,
  discountApproval,
  evaluateDecision,
  fromDmnXml,
  leadRouting,
  toDmnXml,
  validateDecisionTable,
  type DecisionTable,
} from './index.ts';

describe('decision tables', () => {
  it('the P0 tables are valid and survive XML round trips unchanged', async () => {
    for (const table of [complaintSeverity(), leadRouting, discountApproval]) {
      expect(validateDecisionTable(table)).toEqual([]);
      const xml = await toDmnXml(table);
      expect(xml).toContain('https://www.omg.org/spec/DMN/20191111/MODEL/');
      expect(await fromDmnXml(xml)).toEqual(table);
    }
  });

  it('refuses invalid cells, missing cells and ambiguous UNIQUE tables', () => {
    const base = complaintSeverity();
    const broken = (change: Partial<DecisionTable>) =>
      validateDecisionTable({ ...base, ...change });
    const rule = base.rules[0] ?? { id: 'r', inputs: [], outputs: [] };
    expect(broken({ rules: [{ ...rule, inputs: ['critical'] }] })).toEqual([
      'rule_critical: input شدت',
    ]);
    expect(broken({ rules: [{ ...rule, outputs: [] }] })).toEqual([
      'rule_critical: one cell per column',
    ]);
    expect(broken({ hitPolicy: 'UNIQUE', rules: [rule, { ...rule, id: 'rule_copy' }] })).toEqual([
      'rule_copy: same inputs as another rule (UNIQUE)',
    ]);
    expect(broken({ key: '1 bad key' })).toContain('decision key is not a valid name');
    expect(broken({ outputs: [] })).toContain('1 to 10 outputs');
  });

  it('refuses DMN outside the supported subset', async () => {
    const xml = await toDmnXml(leadRouting);
    await expect(
      fromDmnXml(xml.replace('hitPolicy="FIRST"', 'hitPolicy="COLLECT"')),
    ).rejects.toThrow('UNSUPPORTED_DMN');
    await expect(fromDmnXml(xml.replaceAll('typeRef="number"', 'typeRef="date"'))).rejects.toThrow(
      'UNSUPPORTED_DMN',
    );
    await expect(fromDmnXml('<!DOCTYPE x [<!ENTITY e "x">]><x/>')).rejects.toThrow(
      'UNSUPPORTED_DMN',
    );
    await expect(fromDmnXml('not xml')).rejects.toThrow('UNSUPPORTED_DMN');
  });
});

describe('evaluateDecision', () => {
  it('evaluates the P0 tables like Flowable (FIRST hit, typed outputs)', () => {
    const severity = complaintSeverity();
    expect(evaluateDecision(severity, { severity: 'critical' })).toEqual({
      rule: 'rule_critical',
      outputs: { slaDuration: 'PT1H' },
    });
    expect(evaluateDecision(severity, { severity: 'unknown' })?.outputs).toEqual({
      slaDuration: 'P1D',
    });
    expect(evaluateDecision(leadRouting, { score: 80, source: 'phone' })?.rule).toBe('rule_hot');
    expect(evaluateDecision(leadRouting, { score: 10, source: 'phone' })?.rule).toBe('rule_phone');
    expect(evaluateDecision(discountApproval, { discountPercent: 15 })?.outputs).toEqual({
      approver: 'sales_manager',
    });
    expect(evaluateDecision(discountApproval, { discountPercent: 30 })?.outputs).toEqual({
      approver: 'director',
    });
  });

  it('UNIQUE refuses two matching rules', () => {
    const table = { ...leadRouting, hitPolicy: 'UNIQUE' as const };
    expect(() => evaluateDecision(table, { score: 90, source: 'phone' })).toThrow(
      'DECISION_NOT_UNIQUE',
    );
  });
});
