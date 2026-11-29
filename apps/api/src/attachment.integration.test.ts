// @integration — T-117 attachments on real SeaweedFS: admin size limit (413), allowed types with
// content check (415), presigned download URL ≤ 5 min after authz, antivirus (infected refused,
// scanner down → pending without a link until the worker job scans it).
import { request } from 'node:http';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanPendingAttachments } from './modules/tasks/index.ts';
import { caller, startBoardApi, type BoardApi } from './test-support/board.ts';

disableRyukOnWindows();
let api: BoardApi;
let card: string;

beforeAll(async () => {
  api = await startBoardApi();
  card = await api.card('پیوست‌ها', api.teams.a);
}, 300_000);

afterAll(async () => {
  await api?.stop();
});

const PDF = Buffer.from('%PDF-1.7\nقرارداد\n');
const upload = (body: Buffer, type = 'application/pdf', who = api.people.lead) =>
  api.app.inject({
    method: 'POST',
    url: `/api/v1/tasks/${card}/attachments?file_name=${encodeURIComponent('قرارداد.pdf')}`,
    headers: { ...who.headers, 'content-type': type },
    payload: body,
  });
const link = (id: string, who = api.people.lead) =>
  caller(api, who)('GET', `/tasks/${card}/attachments/${id}/url`);
const count = async () =>
  (
    await api.pool.query('SELECT count(*)::int AS n FROM task.attachment WHERE task_id = $1', [
      card,
    ])
  ).rows[0]?.n;

describe('T-117 attachments', () => {
  it('stores an allowed file and serves it through a 5-minute signed URL after authz', async () => {
    const stored = await upload(PDF);
    expect(stored.statusCode).toBe(201);
    expect(stored.json()).toMatchObject({
      file_name: 'قرارداد.pdf',
      file_type: 'pdf',
      scan_status: 'not_scanned',
    });
    const response = await link(stored.json().id);
    expect(response.statusCode).toBe(200);
    const url = new URL(response.json().url);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    const file = await fetch(url);
    expect(Buffer.from(await file.arrayBuffer()).equals(PDF)).toBe(true);
    expect((await link(stored.json().id, api.people.outsider)).statusCode).toBe(404);
    expect((await upload(PDF, 'application/pdf', api.people.outsider)).statusCode).toBe(404);
  });

  it('oversized attachment → 413 under the admin limit, nothing stored', async () => {
    await api.setting('files.max_upload_mb', 1);
    const before = await count();
    const big = Buffer.concat([PDF, Buffer.alloc(1024 * 1024)]);
    const refused = await upload(big);
    expect(refused.statusCode).toBe(413);
    expect(refused.json()).toMatchObject({ code: 'FILE_TOO_LARGE' });
    expect(await count()).toBe(before);
    expect((await upload(PDF)).statusCode).toBe(201);
  });

  it('refuses types the admin did not allow and content that does not match its label (415)', async () => {
    expect((await upload(Buffer.from('{}'), 'application/json')).statusCode).toBe(415);
    expect((await upload(Buffer.from('MZ\x90\x00binary'))).statusCode).toBe(415);
    expect((await upload(PDF, 'application/x-msdownload')).statusCode).toBe(415);
    await api.setting('files.allowed_types', ['png']);
    expect((await upload(PDF)).statusCode).toBe(415);
    await api.setting('files.allowed_types', ['pdf', 'png']);
  });

  it('returns 413 over HTTP when a chunked upload crosses the limit', async () => {
    await api.setting('files.max_upload_mb', 1);
    const address = await api.app.listen({ host: '127.0.0.1', port: 0 });
    const url = new URL(`/api/v1/tasks/${card}/attachments?file_name=large.pdf`, address);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const headers = { ...api.people.lead.headers, 'content-type': 'application/pdf' };
      const upload = request(url, { method: 'POST', headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      upload.on('error', reject);
      upload.write(PDF);
      upload.end(Buffer.alloc(1024 * 1024));
    });
    expect(status).toBe(413);
  });

  it('antivirus on: infected refused, scanner down → pending without link until rescanned', async () => {
    await api.setting('files.antivirus', 'clamav');
    api.scanner(true);
    const infected = await upload(Buffer.from('%PDF-1.7 EICAR'));
    expect(infected.statusCode).toBe(422);
    expect(infected.json()).toMatchObject({ code: 'FILE_INFECTED' });
    const clean = await upload(PDF);
    expect(clean.json()).toMatchObject({ scan_status: 'clean' });

    api.scanner(false);
    const pending = await upload(PDF);
    expect(pending.json()).toMatchObject({ scan_status: 'pending' });
    expect((await link(pending.json().id)).json()).toMatchObject({ code: 'FILE_NOT_SCANNED' });

    api.scanner(true);
    const clamd = api.files.clamd;
    if (!clamd) throw new Error('scanner not set');
    expect(await scanPendingAttachments({ pool: api.pool, store: api.store, clamd })).toBe(false);
    expect((await link(pending.json().id)).statusCode).toBe(200);
    const { rows } = await api.pool.query(
      `SELECT scan_status, count(*)::int AS n FROM task.attachment WHERE task_id = $1 GROUP BY 1`,
      [card],
    );
    expect(rows.find((row) => row.scan_status === 'not_scanned')).toBeUndefined();
    expect(rows.find((row) => row.scan_status === 'infected')).toBeUndefined();
  });

  it('retains infected bytes after rescan and revokes an existing download link', async () => {
    await api.setting('files.antivirus', 'off');
    const bytes = Buffer.from('%PDF-1.7 EICAR');
    const stored = await upload(bytes);
    expect(stored.statusCode).toBe(201);
    const id = stored.json().id;
    const issued = (await link(id)).json().url;
    expect((await fetch(issued)).status).toBe(200);
    await api.setting('files.antivirus', 'clamav');
    api.scanner(true);
    const clamd = api.files.clamd;
    if (!clamd) throw new Error('scanner not set');
    await scanPendingAttachments({ pool: api.pool, store: api.store, clamd });
    expect((await link(id)).json()).toMatchObject({ code: 'FILE_INFECTED' });
    expect((await fetch(issued)).status).toBe(404);
    const { rows } = await api.pool.query('SELECT object_key FROM task.attachment WHERE id = $1', [
      id,
    ]);
    expect(await api.store.get(rows[0].object_key)).toEqual(bytes);
  });
});
