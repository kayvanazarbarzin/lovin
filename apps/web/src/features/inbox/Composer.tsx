'use client';
// Reply composer: a canned reply fills the text, which the agent can still edit; the same text can
// instead be saved as an internal note (never sent to the customer).
import { Button } from '@lavin/ui';
import { useId, useState } from 'react';
import type { CannedReply } from './inbox-model.ts';
import { useT } from '../shell/LocaleProvider.tsx';

const FIELD = 'rounded-control border border-line bg-surface px-3 text-sm text-ink';

export interface ComposerProps {
  canned: CannedReply[];
  busy: boolean;
  /** Text to start with (e.g. an AI-suggested reply the agent chose to use). */
  initialText?: string;
  /** Resolves true when the API accepted the text (the field is then cleared). */
  onReply: (text: string) => Promise<boolean>;
  onNote: (text: string) => Promise<boolean>;
}

function CannedPicker(props: { canned: CannedReply[]; onPick: (text: string) => void }) {
  const t = useT();
  if (props.canned.length === 0) return null;
  return (
    <label className="flex flex-col gap-1 text-sm font-medium text-ink">
      {t('inbox.canned')}
      <select
        className={`h-10 ${FIELD}`}
        value=""
        onChange={(event) => {
          const reply = props.canned.find((item) => item.key === event.target.value);
          if (reply) props.onPick(reply.text);
        }}
      >
        <option value="">{t('inbox.canned.choose')}</option>
        {props.canned.map((reply) => (
          <option key={reply.key} value={reply.key}>
            {reply.title}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Composer(props: ComposerProps) {
  const t = useT();
  const [text, setText] = useState(props.initialText ?? '');
  const fieldId = useId();
  const submit = async (send: (value: string) => Promise<boolean>) => {
    if (text.trim() && (await send(text))) setText('');
  };
  const empty = !text.trim();
  return (
    <form
      className="flex flex-col gap-2 border-t border-line pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(props.onReply);
      }}
    >
      <CannedPicker canned={props.canned} onPick={setText} />
      <label htmlFor={fieldId} className="text-sm font-medium text-ink">
        {t('inbox.reply')}
      </label>
      <textarea
        id={fieldId}
        dir="auto"
        rows={3}
        maxLength={4096}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className={`py-2 ${FIELD} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus`}
      />
      <ComposerButtons disabled={props.busy || empty} onNote={() => void submit(props.onNote)} />
    </form>
  );
}

function ComposerButtons(props: { disabled: boolean; onNote: () => void }) {
  const t = useT();
  return (
    <div className="flex gap-2">
      <Button type="submit" disabled={props.disabled}>
        {t('inbox.reply.send')}
      </Button>
      <Button variant="secondary" disabled={props.disabled} onClick={props.onNote}>
        {t('inbox.note.save')}
      </Button>
    </div>
  );
}
