// Bun --preload for local integration tests only. No request goes to Voyage.
import assert from 'node:assert/strict';
const original = globalThis.fetch;
process.env.VOYAGE_API_KEY = 'mock';
globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
  if (String(input) !== 'https://api.voyageai.com/v1/embeddings') return original(input, options);
  const payload = JSON.parse(String(options?.body));
  assert.equal(payload.model, 'voyage-4-large');
  assert.equal(payload.output_dimension, 1024);
  assert.ok(['document', 'query'].includes(payload.input_type));
  assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer mock');
  return Response.json({
    data: payload.input
      .map((text: string, index: number) => {
        const embedding = Array<number>(1024).fill(0);
        embedding[text.toLowerCase().includes('within') ? 1 : 2] = 1;
        return { index, embedding };
      })
      .reverse(),
  });
}, original);
