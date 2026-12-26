'use client';
// Draft comments (T-315): the thread with author, version and time, and for holders of
// `content.draft.comment` a form that may mention people on the draft (owner, version authors,
// commenters — there is no user search yet); the API notifies the mentioned users.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { addDraftComment } from '../../app/(app)/content/drafts/actions.ts';
import { settled } from '../../lib/settled.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import type { DraftComment, Person } from './draft-model.ts';
import { draftProblemText } from './draft-problems.ts';
import { TextArea } from './TextArea.tsx';

export interface DraftCommentsProps {
  draftId: string;
  comments: DraftComment[];
  people: Person[];
  userId: string | undefined;
  canComment: boolean;
  onSaved: () => void;
}

function Mentions(props: { people: Person[]; chosen: string[]; toggle: (id: string) => void }) {
  const t = useT();
  if (props.people.length === 0) return null;
  return (
    <fieldset className="flex flex-wrap gap-3">
      <legend className="text-sm font-medium">{t('draft.comment.mention')}</legend>
      {props.people.map((person) => (
        <label key={person.id} className="flex items-center gap-1 text-sm">
          <input
            type="checkbox"
            checked={props.chosen.includes(person.id)}
            onChange={() => props.toggle(person.id)}
          />
          <span dir="auto">{person.display_name}</span>
        </label>
      ))}
    </fieldset>
  );
}

function useCommentForm(draftId: string, onSaved: () => void) {
  const t = useT();
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const toggle = (id: string) =>
    setMentions((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const save = async () => {
    const outcome = await settled(addDraftComment(draftId, body, mentions));
    if (!outcome.ok) return setNotice(draftProblemText(outcome, t));
    setBody('');
    setMentions([]);
    setNotice(t('draft.comment.saved'));
    onSaved();
  };
  return { body, setBody, mentions, toggle, notice, save };
}

function CommentForm(props: DraftCommentsProps) {
  const t = useT();
  const { body, setBody, mentions, toggle, notice, save } = useCommentForm(
    props.draftId,
    props.onSaved,
  );
  const others = props.people.filter((person) => person.id !== props.userId);
  return (
    <form
      aria-label={t('draft.comment.new')}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <TextArea
        label={t('draft.comment.body')}
        maxLength={4000}
        required
        value={body}
        onChange={setBody}
      />
      <Mentions people={others} chosen={mentions} toggle={toggle} />
      <Button type="submit" disabled={body.trim() === ''}>
        {t('draft.comment.submit')}
      </Button>
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </form>
  );
}

export function DraftComments(props: DraftCommentsProps) {
  const t = useT();
  const locale = useLocale();
  const names = new Map(props.people.map((person) => [person.id, person.display_name]));
  return (
    <section aria-label={t('draft.comment.title')} className="flex flex-col gap-3">
      <h2>{t('draft.comment.title')}</h2>
      <ul className="flex flex-col gap-2">
        {props.comments.map((comment) => (
          <li
            key={comment.id}
            data-testid="draft-comment"
            className="rounded-control border border-line bg-surface p-2"
          >
            <p className="text-sm text-muted">
              {names.get(comment.author_id) ?? comment.author_id} ·{' '}
              {t('draft.versionNumber', { version: comment.version_number })} ·{' '}
              {formatDate(new Date(comment.created_at), { locale, withTime: true })}
            </p>
            <p dir="auto" className="whitespace-pre-wrap">
              {comment.body}
            </p>
          </li>
        ))}
      </ul>
      {props.canComment ? <CommentForm {...props} /> : null}
    </section>
  );
}
