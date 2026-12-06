'use client';
// A labelled question box with one submit button; the text is cleared when `onAsk` resolves true.
import { Button } from '@lavin/ui';
import { useState, type ReactNode } from 'react';
import { TextAreaField } from '../shell/TextAreaField.tsx';

export interface AskFormProps {
  label: string;
  submit: string;
  busy: boolean;
  maxLength: number;
  onAsk: (text: string) => Promise<boolean>;
  /** Extra fields shown between the text and the button. */
  children?: ReactNode;
}

export function AskForm(props: AskFormProps) {
  const [text, setText] = useState('');
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (value && !props.busy) void props.onAsk(value).then((done) => done && setText(''));
      }}
    >
      <TextAreaField
        label={props.label}
        maxLength={props.maxLength}
        value={text}
        onChange={setText}
      />
      {props.children}
      <div>
        <Button type="submit" disabled={props.busy || !text.trim()}>
          {props.submit}
        </Button>
      </div>
    </form>
  );
}
