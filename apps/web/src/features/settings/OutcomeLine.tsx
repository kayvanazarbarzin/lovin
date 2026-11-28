import { outcomeMessage, type ActionOutcome } from './outcome.ts';

/** Live region for the result of the last settings action. */
export function OutcomeLine({ outcome }: { outcome: ActionOutcome | undefined }) {
  return (
    <p role="status" className={outcome?.ok === false ? 'text-danger-600' : 'text-success-600'}>
      {outcome ? outcomeMessage(outcome) : null}
    </p>
  );
}
