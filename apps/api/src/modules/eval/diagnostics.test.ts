import { describe, expect, it } from 'vitest';
import { diagnoseItem, type ItemEvidence } from './diagnostics.ts';

const [hours, delivery, secret] = ['d-hours', 'd-delivery', 'd-secret'];
const visible = new Map([
  [hours, { title: 'ساعت کاری', version: 2 }],
  [delivery, { title: 'ارسال', version: 1 }],
]);
const hit = (document_id: string, similarity: number) => ({
  document_id,
  title: visible.get(document_id)?.title ?? '',
  similarity,
});
const clean: ItemEvidence = {
  answerKind: 'answer',
  cited: [{ document_id: hours, doc_version: 2 }],
  expected: [hours],
  retrieved: [hit(hours, 0.8), hit(delivery, 0.3)],
  visible,
  faithfulness: { score: 5, passAt: 3 },
  minSimilarity: 0.5,
};
const labelsOf = (change: Partial<ItemEvidence>) => diagnoseItem({ ...clean, ...change }).labels;

describe('RAG diagnostics of one item', () => {
  it('finds nothing in a grounded, current, faithful, cited answer', () => {
    expect(diagnoseItem(clean)).toMatchObject({
      labels: [],
      root_cause: null,
      top_similarity: 0.8,
      grounded: [{ document_id: hours, title: 'ساعت کاری' }],
    });
  });

  it('labels each problem on its own', () => {
    expect(labelsOf({ retrieved: [hit(hours, 0.4)] })).toEqual(['knowledge_gap', 'retrieval_miss']);
    expect(labelsOf({ expected: [delivery] })).toEqual(['retrieval_miss']);
    expect(labelsOf({ cited: [{ document_id: hours, doc_version: 1 }] })).toEqual(['stale_source']);
    expect(labelsOf({ faithfulness: { score: 2, passAt: 3 } })).toEqual(['hallucination']);
    expect(labelsOf({ cited: [], expected: [] })).toEqual(['answer_without_source']);
  });

  it('takes the first label in order as the root cause', () => {
    const diagnosis = diagnoseItem({
      ...clean,
      cited: [],
      expected: [hours],
      retrieved: [hit(delivery, 0.7)],
    });
    expect(diagnosis.labels).toEqual(['retrieval_miss', 'answer_without_source']);
    expect(diagnosis.root_cause).toBe('retrieval_miss');
    expect(diagnosis.missing_sources).toEqual([{ document_id: hours, title: 'ساعت کاری' }]);
  });

  it('a refusal or handoff without sources is not an answer without a source', () => {
    for (const answerKind of ['refused', 'handoff'] as const)
      expect(labelsOf({ answerKind, cited: [], expected: [] })).toEqual([]);
  });

  it('no hallucination without sources or without a Faithfulness score', () => {
    const unfaithful = { faithfulness: { score: 1, passAt: 3 } };
    expect(labelsOf({ ...unfaithful, cited: [], expected: [] })).toEqual(['answer_without_source']);
    expect(labelsOf({ faithfulness: null })).toEqual([]);
  });

  it('never names a document the principal may not see', () => {
    const diagnosis = diagnoseItem({
      ...clean,
      cited: [
        { document_id: hours, doc_version: 2 },
        { document_id: secret, doc_version: 1 },
      ],
      expected: [hours, secret],
    });
    expect(diagnosis.labels).toEqual([]);
    expect(diagnosis.hidden_expected).toBe(1);
    expect(JSON.stringify(diagnosis)).not.toContain(secret);
  });
});
