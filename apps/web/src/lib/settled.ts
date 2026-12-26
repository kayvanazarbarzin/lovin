// Server actions called in the browser (T-620). When no answer comes (the connection broke, the
// program was updated under an open page, the server failed) the call rejects: a panel would stay
// busy for good, and a form in a transition would give way to the error page. These two turn that
// into an outcome the caller already knows. They never send again: the work may have been done.
import { unstable_isUnrecognizedActionError, unstable_rethrow } from 'next/navigation';

/** The refusal of an action whose answer never came; `problemKey` has the texts. */
export interface Lost {
  ok: false;
  status: 0;
  code: 'CONNECTION_LOST' | 'PAGE_OUTDATED' | 'ERROR';
}

function codeOf(error: unknown): Lost['code'] {
  if (unstable_isUnrecognizedActionError(error)) return 'PAGE_OUTDATED';
  // What `fetch` throws in every browser when a request gets no response.
  return error instanceof TypeError ? 'CONNECTION_LOST' : 'ERROR';
}

/** The action's answer, or what `instead` makes of its loss. A redirect goes through. */
export async function answerOr<T, F>(answer: Promise<T>, instead: (lost: Lost) => F) {
  try {
    return await answer;
  } catch (error) {
    unstable_rethrow(error);
    return instead({ ok: false, status: 0, code: codeOf(error) });
  }
}

/** The action's answer, or `Lost` in its place, for actions that answer with an `Outcome`. */
export const settled = <T>(answer: Promise<T>): Promise<T | Lost> =>
  answerOr(answer, (lost) => lost);
