'use client';
// Comments of the task page (T-569): author, time and the people each one mentions, by name; a
// new comment can mention anyone the card names (its people and the card's team). The API tells
// each mentioned user through a notification and never the author.
import { formatDate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useId } from 'react';
import { addComment } from '../../app/(app)/tasks/[id]/actions.ts';
import { useLocale, useT } from '../shell/LocaleProvider.tsx';
import { ActionForm } from './ActionForm.tsx';
import { nameOf, type Person, type TaskComment } from './task-model.ts';

function Comment({ comment, people }: { comment: TaskComment; people: Person[] }) {
  const t = useT();
  const locale = useLocale();
  const name = (id: string) => nameOf(people, id) ?? t('tasks.page.colleague');
  const mentioned = comment.mentions.map(name).join(t('common.listSeparator'));
  return (
    <li className="flex flex-col gap-1 rounded-control border border-line bg-surface p-3 text-sm">
      <p className="flex gap-3 text-muted">
        <bdi className="font-medium text-ink">{name(comment.author_id)}</bdi>
        <time dateTime={comment.created_at}>
          {formatDate(new Date(comment.created_at), { locale, withTime: true })}
        </time>
      </p>
      <p dir="auto" className="whitespace-pre-line">
        {comment.body}
      </p>
      {comment.mentions.length ? (
        <p className="text-muted">{t('tasks.comments.mentioned', { names: mentioned })}</p>
      ) : null}
    </li>
  );
}

function CommentForm(props: { taskId: string; choices: Person[] }) {
  const t = useT();
  const id = useId();
  return (
    <ActionForm
      action={addComment.bind(null, props.taskId)}
      label={t('tasks.comments.add')}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {t('tasks.comments.body')}
        </label>
        <textarea
          id={id}
          name="body"
          dir="auto"
          rows={3}
          maxLength={4000}
          required
          className="rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink"
        />
      </div>
      {props.choices.length ? (
        <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <legend className="mb-1 font-medium text-ink">{t('tasks.comments.mentions')}</legend>
          {props.choices.map((person) => (
            <label key={person.id} className="flex items-center gap-2">
              <input type="checkbox" name="mentions" value={person.id} className="size-4" />
              <bdi>{person.display_name}</bdi>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div>
        <Button type="submit">{t('tasks.comments.add')}</Button>
      </div>
    </ActionForm>
  );
}

export function TaskComments(props: {
  taskId: string;
  comments: TaskComment[];
  people: Person[];
  choices: Person[];
  canEdit: boolean;
}) {
  const t = useT();
  return (
    <section aria-labelledby="task-comments" className="flex flex-col gap-3">
      <h2 id="task-comments" className="font-semibold">
        {t('tasks.comments.title')}
      </h2>
      {props.comments.length ? (
        <ul className="flex flex-col gap-2">
          {props.comments.map((comment) => (
            <Comment key={comment.id} comment={comment} people={props.people} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('tasks.comments.empty')}</p>
      )}
      {props.canEdit ? <CommentForm taskId={props.taskId} choices={props.choices} /> : null}
    </section>
  );
}
