// @integration — object store on a real SeaweedFS: put/get/remove and presigned download URLs that
// carry the file name and expire after at most 5 minutes.
import { disableRyukOnWindows, startSeaweed, type StartedSeaweed } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { objectStore, type ObjectStore } from './index.ts';

disableRyukOnWindows();
let seaweed: StartedSeaweed;
let store: ObjectStore;

beforeAll(async () => {
  seaweed = await startSeaweed();
  store = objectStore({ ...seaweed, bucket: 'lavin-test' });
  await store.ensureBucket();
  await store.ensureBucket(); // idempotent
}, 300_000);

afterAll(async () => {
  await seaweed?.stop();
});

describe('SeaweedFS object store', () => {
  it('stores, serves through a signed URL and removes an object', async () => {
    const body = Buffer.from('%PDF-1.7 قرارداد');
    await store.put('t/1/a.pdf', body, 'application/pdf');
    expect((await store.get('t/1/a.pdf')).equals(body)).toBe(true);

    const url = await store.downloadUrl('t/1/a.pdf', { fileName: 'قرارداد.pdf', seconds: 3_600 });
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('300');
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain(
      encodeURIComponent('قرارداد.pdf'),
    );
    expect(Buffer.from(await response.arrayBuffer()).equals(body)).toBe(true);

    const unsigned = await fetch(url.split('?')[0] ?? '');
    expect(unsigned.status).toBe(403);
    const tampered = new URL(url);
    tampered.searchParams.set('X-Amz-Expires', '86400');
    expect((await fetch(tampered)).status).toBe(403);

    await store.remove('t/1/a.pdf');
    await expect(store.get('t/1/a.pdf')).rejects.toThrow();
  });
});
