// Reads an SSE response in the background (inbox and CTI integration tests); `until` resolves with
// the text seen so far once `done` accepts it or the timeout passes, then closes the stream.
import type { TestPerson } from '@lavin/test-kit';

export function openStream(url: string, who: TestPerson) {
  const controller = new AbortController();
  let text = '';
  const reading = (async () => {
    const response = await fetch(url, { headers: who.headers, signal: controller.signal });
    const decoder = new TextDecoder();
    for await (const chunk of response.body as AsyncIterable<Uint8Array>)
      text += decoder.decode(chunk, { stream: true });
  })().catch(() => undefined);
  return {
    until: async (done: (data: string) => boolean, timeoutMs = 10_000) => {
      const end = Date.now() + timeoutMs;
      while (!done(text) && Date.now() < end)
        await new Promise((resolve) => setTimeout(resolve, 100));
      controller.abort();
      await reading;
      return text;
    },
  };
}
