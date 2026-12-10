// RAG diagnostics of one run item (T-408, PRD EVL-006), from what the run stored (the answer, its
// cited sources, the Faithfulness judgement) and a fresh retrieval of the case's question as the
// run's principal. Labels:
// - knowledge_gap: no retrieved chunk reaches the chat core's similarity threshold;
// - retrieval_miss: an expected document (one the principal may see) is not among the grounded hits;
// - stale_source: a cited document version is older than the document's current version;
// - hallucination: Faithfulness scored below its pass mark although the answer cites sources;
// - answer_without_source: an answer (not a refusal or handoff) that cites nothing.
// The root cause is the first label in that order: missing knowledge explains a miss, a miss explains
// what the model did next. Only documents the principal may see are ever named.
export const LABELS = [
  'knowledge_gap',
  'retrieval_miss',
  'stale_source',
  'hallucination',
  'answer_without_source',
] as const;
export type Label = (typeof LABELS)[number];

export interface DocumentRef {
  document_id: string;
  title: string;
}
/** A document the principal may see, with its current version. */
export interface VisibleDocument {
  title: string;
  version: number;
}

export interface ItemEvidence {
  answerKind: 'answer' | 'refused' | 'handoff';
  cited: { document_id: string; doc_version: number }[];
  expected: string[];
  /** The principal's top-k (retrieve applies the ACL, so each one may be named). */
  retrieved: (DocumentRef & { similarity: number | null })[];
  /** Documents among the cited and expected ones that the principal may see. */
  visible: Map<string, VisibleDocument>;
  faithfulness: { score: number; passAt: number } | null;
  minSimilarity: number;
}

const unique = (ids: string[]) => [...new Set(ids)];

function named(ids: string[], visible: Map<string, VisibleDocument>): DocumentRef[] {
  return unique(ids).flatMap((id) => {
    const document = visible.get(id);
    return document ? [{ document_id: id, title: document.title }] : [];
  });
}

function staleSources(evidence: ItemEvidence) {
  return evidence.cited.flatMap((source) => {
    const current = evidence.visible.get(source.document_id);
    if (!current || source.doc_version >= current.version) return [];
    const { document_id, doc_version } = source;
    return [
      {
        document_id,
        title: current.title,
        cited_version: doc_version,
        current_version: current.version,
      },
    ];
  });
}

export function diagnoseItem(evidence: ItemEvidence) {
  const hits = evidence.retrieved.filter((hit) => (hit.similarity ?? 0) >= evidence.minSimilarity);
  const grounded = unique(hits.map((hit) => hit.document_id));
  const similarities = evidence.retrieved.map((hit) => hit.similarity ?? 0);
  const expected = unique(evidence.expected);
  const missing = expected.filter((id) => evidence.visible.has(id) && !grounded.includes(id));
  const stale = staleSources(evidence);
  const { faithfulness } = evidence;
  const found: Record<Label, boolean> = {
    knowledge_gap: grounded.length === 0,
    retrieval_miss: missing.length > 0,
    stale_source: stale.length > 0,
    hallucination:
      evidence.cited.length > 0 &&
      faithfulness !== null &&
      faithfulness.score < faithfulness.passAt,
    answer_without_source: evidence.answerKind === 'answer' && evidence.cited.length === 0,
  };
  const labels = LABELS.filter((label) => found[label]);
  return {
    labels,
    root_cause: labels[0] ?? null,
    top_similarity: similarities.length ? Math.max(...similarities) : null,
    grounded: grounded.map((id) => ({
      document_id: id,
      title: hits.find((hit) => hit.document_id === id)?.title ?? '',
    })),
    missing_sources: named(missing, evidence.visible),
    hidden_expected: expected.filter((id) => !evidence.visible.has(id)).length,
    stale_sources: stale,
    faithfulness_score: faithfulness?.score ?? null,
  };
}
export type ItemDiagnosis = ReturnType<typeof diagnoseItem>;
