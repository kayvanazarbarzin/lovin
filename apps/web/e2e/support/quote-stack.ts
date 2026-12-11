// Quote approval for the sales document browser test (T-542): Flowable 7.2 with the quote process
// and the discount rule deployed for the tenant, and the document consumer run in-process the way
// the worker runs it: a new version gets its PDF (printed by Chromium, as the worker prints it)
// and its approval run; decisions and deliveries move the run on.
import { randomUUID } from 'node:crypto';
import { documentConsumer } from '@lavin/api';
import { discountApproval, quoteApproval, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import { handleOnce, type EventEnvelope } from '@lavin/events';
import { startFlowable } from '@lavin/test-kit';
import { flowableClient } from '@lavin/workflow-facade';
import { chromium, type Browser } from '@playwright/test';
import type pg from 'pg';
import { Network } from 'testcontainers';

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

async function printPdf(
  browser: Browser,
  page: { title: string; date: string; paragraphs: string[] },
) {
  const tab = await browser.newPage();
  try {
    const body = [page.title, page.date, ...page.paragraphs].map(
      (text) => `<p>${escaped(text)}</p>`,
    );
    await tab.setContent(
      `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8">${body.join('')}`,
    );
    return await tab.pdf({ format: 'A4' });
  } finally {
    await tab.close();
  }
}

async function pump(pool: pg.Pool, consumer: ReturnType<typeof documentConsumer>) {
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT * FROM evnt.outbox o WHERE event_type = 'sale.document.changed.v1'
       AND NOT EXISTS (SELECT 1 FROM evnt.inbox i WHERE i.consumer = $1 AND i.event_id = o.id)
     ORDER BY occurred_at`,
    [consumer.consumer],
  );
  for (const row of rows) {
    const event = {
      ...row,
      event_id: row['id'],
      occurred_at: (row['occurred_at'] as Date).toISOString(),
    } as unknown as EventEnvelope;
    await handleOnce({ pool, ...consumer }, event);
  }
}

export async function startQuoteApproval(pool: pg.Pool, tenantId: string) {
  const network = await new Network().start();
  const bpm = await startFlowable(network);
  const engine = flowableClient(bpm.rest);
  const deploy = { tenantId, id: randomUUID() };
  await engine.deployVersion({ ...deploy, kind: 'dmn', xml: await toDmnXml(discountApproval) });
  await engine.deployVersion({ ...deploy, id: randomUUID(), xml: await toBpmnXml(quoteApproval) });
  const browser = await chromium.launch();
  const consumer = documentConsumer(tenantId, engine, (page) => printPdf(browser, page));
  let running = true;
  const loop = (async () => {
    while (running) {
      await pump(pool, consumer).catch((error: unknown) => console.error('quote pump', error));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
      await browser.close();
      await bpm.data.end();
      await bpm.stop();
      await network.stop();
    },
  };
}
