import { aiModelsSchema, aiRemoteProviderSchema, AI_MODELS_DEFAULT } from '@lavin/settings';
import { describe, expect, it } from 'vitest';
import { lines } from './provider.ts';

function streamed(parts: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
  return new Response(body);
}

describe('stream lines', () => {
  it('joins lines split across chunks, including multi-byte Persian text', async () => {
    const bytes = new TextEncoder().encode('data: {"t":"سلام"}\n\ndata: [DONE]');
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 13)); // cuts inside «س»
          controller.enqueue(bytes.slice(13));
          controller.close();
        },
      }),
    );
    const read: string[] = [];
    for await (const line of lines(response)) read.push(line);
    expect(read).toEqual(['data: {"t":"سلام"}', 'data: [DONE]']);
  });
  it('skips blank lines', async () => {
    const read: string[] = [];
    for await (const line of lines(streamed(['{"a":1}\n', '\n', '{"b":2}\n']))) read.push(line);
    expect(read).toEqual(['{"a":1}', '{"b":2}']);
  });
});

describe('AI settings', () => {
  it('defaults follow the T-024 benchmark', () => {
    expect(aiModelsSchema.parse(AI_MODELS_DEFAULT).chat).toEqual({
      provider: 'ollama',
      model: 'qwen2.5:7b',
    });
  });
  it('remote provider: enabling needs the DLP review, and only https', () => {
    const base = { enabled: true, dlp_approved: true, base_url: 'https://llm.example.test/v1' };
    expect(aiRemoteProviderSchema.safeParse(base).success).toBe(true);
    expect(aiRemoteProviderSchema.safeParse({ ...base, dlp_approved: false }).success).toBe(false);
    expect(
      aiRemoteProviderSchema.safeParse({ ...base, enabled: false, dlp_approved: false }).success,
    ).toBe(true);
    expect(
      aiRemoteProviderSchema.safeParse({ ...base, base_url: 'http://llm.example.test' }).success,
    ).toBe(false);
  });
});
