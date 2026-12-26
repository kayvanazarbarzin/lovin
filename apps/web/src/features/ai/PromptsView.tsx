'use client';
// Prompt registry admin (T-310): versions per key, the selected version with its steps, and a
// new-draft form. After a step the page is re-read from the API (the server's state wins).
import { type MessageKey } from '@lavin/i18n';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createDraft } from '../../app/(app)/admin/ai/prompts/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { settled } from '../../lib/settled.ts';
import { NewDraftForm, type DraftInput } from './NewDraftForm.tsx';
import { problemText } from './problems.ts';
import type { PromptDetail, PromptVersion } from './prompt-model.ts';
import { PromptEditor } from './PromptEditor.tsx';
import { PromptList } from './PromptList.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface PromptsViewProps {
  versions: PromptVersion[];
  selected: PromptDetail | null;
  canEdit: boolean;
  canPublish: boolean;
}

const EMPTY: DraftInput = { key: '', body: '', model_ref: 'chat' };
const PAGE = '/admin/ai/prompts';

function usePromptSteps() {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const run = async (action: () => Promise<Outcome<unknown>>, done: MessageKey, gone = false) => {
    setBusy(true);
    const outcome = await settled(action());
    setBusy(false);
    setNotice(
      outcome.ok
        ? { text: t(done), failed: false }
        : { text: problemText(outcome, t), failed: true },
    );
    if (!outcome.ok) return;
    const created = (outcome.value as { id?: string } | undefined)?.id;
    if (gone) router.push(PAGE);
    else if (created && done === 'ai.prompt.created') router.push(`${PAGE}?id=${created}`);
    else router.refresh();
  };
  return { busy, notice, run };
}

export function PromptsView(props: PromptsViewProps) {
  const { busy, notice, run } = usePromptSteps();
  const [template, setTemplate] = useState({ draft: EMPTY, revision: 0 });
  const { selected } = props;
  return (
    <div className="grid gap-6 lg:grid-cols-[16rem_1fr]">
      <PromptList versions={props.versions} selectedId={selected?.id} />
      <div className="flex flex-col gap-6">
        <p role="status" className={notice.failed ? 'text-danger-600' : 'text-success-600'}>
          {notice.text}
        </p>
        {selected ? (
          <PromptEditor
            key={`${selected.id}:${selected.status}`}
            prompt={selected}
            canEdit={props.canEdit}
            canPublish={props.canPublish}
            busy={busy}
            run={(action, done, gone) => void run(action, done, gone)}
            onCopy={(prompt) =>
              setTemplate((current) => ({
                draft: { key: prompt.key, body: prompt.body, model_ref: prompt.model_ref },
                revision: current.revision + 1,
              }))
            }
          />
        ) : null}
        {props.canEdit ? (
          <NewDraftForm
            key={template.revision}
            initial={template.draft}
            busy={busy}
            onCreate={(draft) => void run(() => createDraft(draft), 'ai.prompt.created')}
          />
        ) : null}
      </div>
    </div>
  );
}
