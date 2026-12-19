import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { recordingHref, recordingProblem, recordingToken } from './recording-model.ts';

describe('call recording model (T-571)', () => {
  it('takes the token only from the API’s one-time recording link', () => {
    const token = randomBytes(32).toString('base64url');
    expect(recordingToken(`/api/v1/public/cti/recordings/${token}`)).toBe(token);
    expect(recordingToken(`/api/v1/public/sales/documents/${token}`)).toBeNull();
    expect(recordingToken('/api/v1/public/cti/recordings/../../admin/settings')).toBeNull();
    expect(recordingToken(`/api/v1/public/cti/recordings/${token}x`)).toBeNull();
    expect(recordingToken(`https://evil.example/api/v1/public/cti/recordings/${token}`)).toBeNull();
  });

  it('builds the BFF address, with download only when asked', () => {
    const id = '0e3c6a1e-4b8f-4f5e-9c39-2f3d4e5f6a7b';
    expect(recordingHref(id)).toBe(`/cti/recordings/${id}`);
    expect(recordingHref(id, true)).toBe(`/cti/recordings/${id}?download=1`);
  });

  it('names the problem by status', () => {
    expect(recordingProblem(404)).toBe('callRecording.notFound');
    expect(recordingProblem(409)).toBe('callRecording.notReady');
    expect(recordingProblem(503)).toBe('callRecording.storageOff');
    expect(recordingProblem(502)).toBe('callRecording.failed');
    expect(recordingProblem(401)).toBe('callRecording.failed');
  });
});
