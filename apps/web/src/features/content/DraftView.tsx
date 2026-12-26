'use client';
// Content draft page (T-315): block editor (when the caller may edit this draft) beside the
// channel preview, then the version history with diff and rollback, then the comments. Saving and
// rollback send the draft version as If-Match; a stale page gets the conflict text.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { rollbackDraft, saveDraftVersion } from '../../app/(app)/content/drafts/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import { useUnsavedWarning } from '../shell/useUnsaved.ts';
import type { Asset } from './asset-model.ts';
import type { Block, DraftComment, DraftDetail, VersionMeta } from './draft-model.ts';
import { draftProblemText } from './draft-problems.ts';
import { DraftComments } from './DraftComments.tsx';
import { DraftEditor } from './DraftEditor.tsx';
import { DraftHistory } from './DraftHistory.tsx';
import { DraftPreview } from './DraftPreview.tsx';

export interface DraftViewProps {
  draft: DraftDetail;
  versions: VersionMeta[];
  comments: DraftComment[];
  images: Asset[];
  userId: string | undefined;
  can: { edit: boolean; comment: boolean };
}

function useDraft(initial: DraftDetail) {
  const t = useT();
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [blocks, setBlocks] = useState<Block[]>(initial.blocks);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const run = async (call: () => ReturnType<typeof saveDraftVersion>) => {
    setBusy(true);
    const outcome = await settled(call());
    setBusy(false);
    if (!outcome.ok) return setNotice(draftProblemText(outcome, t));
    setDraft(outcome.value);
    setBlocks(outcome.value.blocks);
    setNotice(t('draft.saved', { version: outcome.value.current_version }));
    router.refresh();
  };
  const save = () => run(() => saveDraftVersion(draft.id, draft.version, blocks));
  const rollback = (number: number) => run(() => rollbackDraft(draft.id, draft.version, number));
  const dirty = JSON.stringify(blocks) !== JSON.stringify(draft.blocks);
  useUnsavedWarning(dirty);
  return { draft, blocks, setBlocks, busy, notice, dirty, save, rollback, refresh: router.refresh };
}

type DraftState = ReturnType<typeof useDraft>;

function Workspace({ state, props }: { state: DraftState; props: DraftViewProps }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {props.can.edit ? (
        <DraftEditor
          blocks={state.blocks}
          images={props.images}
          busy={state.busy}
          dirty={state.dirty}
          onChange={state.setBlocks}
          onSave={() => void state.save()}
        />
      ) : null}
      <DraftPreview blocks={state.blocks} assets={props.images} />
    </div>
  );
}

export function DraftView(props: DraftViewProps) {
  const t = useT();
  const state = useDraft(props.draft);
  const { draft } = state;
  // People come from the server props, which refresh after a comment; local state does not.
  const people = props.draft.people;
  const names = new Map(people.map((person) => [person.id, person.display_name]));
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted">
        {t(`draft.formats.${draft.format}`)} ·{' '}
        {t('draft.versionNumber', { version: draft.current_version })}
      </p>
      <Workspace state={state} props={props} />
      <p role="status" aria-live="polite">
        {state.notice}
      </p>
      <DraftHistory
        draftId={draft.id}
        versions={props.versions}
        current={draft.current_version}
        names={names}
        canEdit={props.can.edit}
        busy={state.busy}
        onRollback={(number) => void state.rollback(number)}
      />
      <DraftComments
        draftId={draft.id}
        comments={props.comments}
        people={people}
        userId={props.userId}
        canComment={props.can.comment}
        onSaved={state.refresh}
      />
    </div>
  );
}
