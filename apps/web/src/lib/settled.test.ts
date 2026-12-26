import { redirect, unstable_isUnrecognizedActionError } from 'next/navigation';
import { describe, expect, it } from 'vitest';
import { problemKey } from './problems.ts';
import { answerOr, settled } from './settled.ts';

const lost = (code: string) => ({ ok: false, status: 0, code });

describe('settled', () => {
  it('gives the answer of the action as it is', async () => {
    const refusal = { ok: false, status: 409, code: 'VERSION_CONFLICT' };
    expect(await settled(Promise.resolve(refusal))).toBe(refusal);
    expect(await settled(Promise.resolve(null))).toBeNull();
  });

  it('says that the connection broke', async () => {
    const answer = Promise.reject(new TypeError('Failed to fetch'));
    expect(await settled(answer)).toEqual(lost('CONNECTION_LOST'));
  });

  it('says that the page is older than the server', async () => {
    const { UnrecognizedActionError } =
      await import('next/dist/client/components/unrecognized-action-error.js');
    const error = new UnrecognizedActionError('Server Action "x" was not found on the server.');
    expect(unstable_isUnrecognizedActionError(error)).toBe(true);
    expect(await settled(Promise.reject(error))).toEqual(lost('PAGE_OUTDATED'));
  });

  it('gives any other failure the general code', async () => {
    expect(await settled(Promise.reject(new Error('server error')))).toEqual(lost('ERROR'));
  });

  it('lets a redirect of the action through', async () => {
    const answer = (async () => redirect('/tasks'))();
    await expect(settled(answer)).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
  });
});

describe('answerOr', () => {
  it('puts something else in the place of a lost answer only', async () => {
    expect(await answerOr(Promise.resolve([1]), () => null)).toEqual([1]);
    expect(await answerOr(Promise.reject(new TypeError('x')), () => null)).toBeNull();
    const code = await answerOr(Promise.reject(new TypeError('x')), (problem) => problem.code);
    expect(code).toBe('CONNECTION_LOST');
  });
});

describe('problemKey', () => {
  it('knows a lost answer on every page', () => {
    expect(problemKey({}, { status: 0, code: 'CONNECTION_LOST' })).toBe('common.connectionLost');
    expect(problemKey({}, { code: 'PAGE_OUTDATED' })).toBe('common.pageOutdated');
    expect(problemKey({}, { status: 0, code: 'ERROR' })).toBe('common.error');
  });
});
