import { describe, expect, it } from 'vitest';
import { SUBMIT_GUARD } from './submit-guard.ts';

type SubmitListener = (event: {
  target: { hasAttribute: (name: string) => boolean };
  preventDefault: () => void;
}) => void;

/** Runs the inline script and says whether it stops the submit of a form with `attributes`. */
function stops(attributes: string[]): boolean {
  let listener: SubmitListener | undefined;
  const addEventListener = (type: string, added: SubmitListener, capture: boolean) => {
    expect([type, capture]).toEqual(['submit', true]);
    listener = added;
  };
  new Function('addEventListener', SUBMIT_GUARD)(addEventListener);
  let stopped = false;
  listener?.({
    target: { hasAttribute: (name) => attributes.includes(name) },
    preventDefault: () => {
      stopped = true;
    },
  });
  return stopped;
}

describe('submit guard', () => {
  it('stops the native submit of a form that only React handles', () => {
    expect(stops([])).toBe(true);
    expect(stops(['class', 'aria-label'])).toBe(true);
  });

  it('leaves filter forms, sign-out and server action forms to the browser and React', () => {
    expect(stops(['method'])).toBe(false);
    expect(stops(['method', 'action'])).toBe(false);
    expect(stops(['action'])).toBe(false);
  });

  it('can stand inside a script element', () => {
    expect(SUBMIT_GUARD).not.toMatch(/<|-->/u);
  });
});
