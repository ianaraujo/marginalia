export const hasVoyage = !!process.env.VOYAGE_API_KEY;
export async function embed(input: string[], type: 'document' | 'query') {
  const response = await fetch('https://api.voyageai.com/v1/embeddings', {
    method: 'POST',
    signal: AbortSignal.timeout(45000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.VOYAGE_API_KEY}`,
    },
    body: JSON.stringify({
      input,
      model: 'voyage-4-large',
      input_type: type,
      output_dimension: 1024,
      truncation: true,
    }),
  });
  if (!response.ok) throw new Error(`Voyage API status ${response.status}`);
  const { data } = (await response.json()) as { data: { index: number; embedding: number[] }[] };
  data.sort((a, b) => a.index - b.index);
  if (
    data.length !== input.length ||
    data.some(
      (row, i) =>
        row.index !== i || row.embedding.length !== 1024 || !row.embedding.every(Number.isFinite),
    )
  )
    throw new Error('Invalid Voyage response');
  return data.map((row) => row.embedding);
}
