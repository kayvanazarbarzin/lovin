'use client';
// A suite's current rubric (T-410, PRD EVL-003) and, for `eval.rubric.manage`, its next version
// typed as JSON (judges, checks, gate). The API validates it and keeps every version unchanged.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { saveRubric } from '../../app/(app)/eval/actions.ts';
import { FormShell } from '../marketing/FormShell.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import { TextAreaField } from '../shell/TextAreaField.tsx';
import { JUDGES, type Judge } from './eval-model.ts';
import { useEvalAction } from './use-eval-action.ts';

export interface RubricVersion {
  number: number;
  rubric: { judges?: Partial<Record<Judge, unknown>> };
}

const STARTER = { judges: { expectation: {} }, checks: {} };

function RubricEditor({ suiteId, current }: { suiteId: string; current: RubricVersion | null }) {
  const t = useT();
  const router = useRouter();
  const action = useEvalAction();
  const [text, setText] = useState(() => JSON.stringify(current?.rubric ?? STARTER, null, 2));
  const [note, setNote] = useState('');
  const save = () =>
    action.run(
      () => saveRubric({ suiteId, text, note }),
      (saved) => {
        action.setNotice(t('eval.rubric.saved', { version: saved.number }));
        router.refresh();
      },
    );
  return (
    <FormShell
      label={t('eval.rubric.edit')}
      submit={t('eval.rubric.save')}
      busy={action.busy}
      notice={action.notice}
      onSubmit={() => void save()}
    >
      <div className="md:col-span-2" dir="ltr">
        <TextAreaField
          label={t('eval.rubric.json')}
          rows={8}
          maxLength={20_000}
          value={text}
          onChange={setText}
        />
      </div>
      <TextAreaField
        label={t('eval.rubric.note')}
        maxLength={500}
        value={note}
        onChange={setNote}
      />
    </FormShell>
  );
}

export function RubricPanel(props: {
  suiteId: string;
  current: RubricVersion | null;
  canManage: boolean;
}) {
  const t = useT();
  // Stored JSON keeps its own key order; judges are shown in the fixed order.
  const judges = JUDGES.filter((judge) => props.current?.rubric.judges?.[judge] !== undefined);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="eval-rubric">
      <h2 id="eval-rubric" className="text-lg font-semibold">
        {t('eval.rubric.title')}
      </h2>
      <p data-testid="rubric-current">
        {props.current
          ? t('eval.rubric.current', {
              version: props.current.number,
              judges: judges
                .map((judge) => t(`eval.judge.${judge}`))
                .join(t('common.listSeparator')),
            })
          : t('eval.rubric.none')}
      </p>
      {props.canManage ? <RubricEditor suiteId={props.suiteId} current={props.current} /> : null}
    </section>
  );
}
