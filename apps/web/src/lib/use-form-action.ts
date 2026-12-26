'use client';
// A form whose server action works before React is ready (T-620). Until then the page holds the
// server's own action and the browser can send the form without any script. Afterwards the form is
// sent from here: a lost answer becomes a state of the form instead of the error page, and what was
// typed stays (React empties a form after its `action`, a refused one too).
import { startTransition, useActionState, useSyncExternalStore, type FormEvent } from 'react';
import { answerOr, type Lost } from './settled.ts';

const never = () => () => undefined;
/** False on the server and while React takes over the page, true from then on. */
const useReady = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

export function useFormAction<S>(
  action: (state: Awaited<S>, form: FormData) => Promise<Awaited<S>>,
  initial: Awaited<S>,
  onLost: (lost: Lost) => Awaited<S>,
) {
  const ready = useReady();
  const reporting = (state: Awaited<S>, form: FormData) => answerOr(action(state, form), onLost);
  const [state, run, pending] = useActionState(ready ? reporting : action, initial);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => run(form));
  };
  return { state, pending, form: { action: run, onSubmit } };
}
